// Pure calculation: derives per-component IP/FQDN totals for the current project configuration
// from the static COMPONENT_REFERENCE table.

import { COMPONENT_REFERENCE } from './reference.js?v=1.34.0';
import { isVcf91Plus, effectiveHostCount, logsLabel, wldHasOwnNsxManager, wldHasEdge, vnaNodeCount, aviControllerCount, needsLicenseHub } from './data.js?v=1.34.0';
import { buildMgmtServicesPlan } from './mgmtservices.js?v=1.34.0';

const MGMT_DOMAIN_LABEL = 'Management Domain';

function ref(id) { return COMPONENT_REFERENCE.find(c => c.id === id); }

function sumPerDomain(perDomain) {
  return {
    units: perDomain.reduce((s, d) => s + d.units, 0),
    totalIps: perDomain.reduce((s, d) => s + d.totalIps, 0),
    totalFqdns: perDomain.reduce((s, d) => s + d.totalFqdns, 0),
  };
}

// Each rule returns { units, totalIps, totalFqdns, perDomain? } derived from project/mgmt/workloadDomains.
// perDomain (when present) is [{ domain, units, totalIps, totalFqdns }] — one entry per domain that
// actually carries this component, since each domain (Management + each Workload Domain) is its own
// VLAN/network pool in VCF and IP requirements should not be conflated across domains.
const RULES = {
  'vcf-mgmt-services'(mgmt, workloadDomains, project) {
    // 9.1+: Fleet / Instance / Services Runtime / Identity Broker endpoint FQDNs (1 IP each, outside the pool) +
    // the services runtime node pool (core/mgmtservices.js). The Log Management FQDN is counted under
    // 'ops-for-logs', its node IPs are part of the pool here. 9.0: the single Fleet appliance.
    const plan = buildMgmtServicesPlan(mgmt, project || {});
    if (!plan) return { units: 1, totalIps: 1, totalFqdns: 1 };
    const fqdns = plan.endpoints.filter(e => e.key !== 'logs-vip').length;
    return { units: 1, totalIps: fqdns + plan.pool.size, totalFqdns: fqdns };
  },
  'sddc-manager'(mgmt) {
    const r = ref('sddc-manager');
    return { units: 1, totalIps: r.ipsPerUnit, totalFqdns: r.fqdnsPerUnit };
  },
  'license-server'(mgmt) {
    const r = ref('license-server');
    const units = (mgmt.vcfOperations?.enabled && mgmt.vcfOperations?.licenseServerEnabled) ? 1 : 0;
    return { units, totalIps: units * r.ipsPerUnit, totalFqdns: units * r.fqdnsPerUnit };
  },
  'vcenter'(mgmt, workloadDomains) {
    const r = ref('vcenter');
    const perDomain = [
      { domain: MGMT_DOMAIN_LABEL, units: 1, totalIps: r.ipsPerUnit, totalFqdns: r.fqdnsPerUnit },
      ...workloadDomains.map(w => ({ domain: w.domainName, units: 1, totalIps: r.ipsPerUnit, totalFqdns: r.fqdnsPerUnit })),
    ];
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'nsx-manager'(mgmt, workloadDomains) {
    const mgmtNodes = (mgmt.nsxManagerMode === 'clustered' ? 3 : 1) + 1;
    const wlds = workloadDomains.filter(wldHasOwnNsxManager);
    const perDomain = [
      { domain: MGMT_DOMAIN_LABEL, units: 1, totalIps: mgmtNodes, totalFqdns: mgmtNodes },
      ...wlds.map(w => {
        const nodes = (w.nsxManagerMode === 'clustered' ? 3 : 1) + 1;
        return { domain: w.domainName, units: 1, totalIps: nodes, totalFqdns: nodes };
      }),
    ];
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'nsx-edge'(mgmt, workloadDomains) {
    const wlds = workloadDomains.filter(wldHasEdge);
    const perDomain = [
      ...(mgmt.nsxEdgeDeployed ? [{ domain: MGMT_DOMAIN_LABEL, units: 1, totalIps: mgmt.nsxEdgeNodeCount, totalFqdns: mgmt.nsxEdgeNodeCount }] : []),
      ...wlds.map(w => ({ domain: w.domainName, units: 1, totalIps: w.edgeNodeCount, totalFqdns: w.edgeNodeCount })),
    ];
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'esxi-host'(mgmt, workloadDomains) {
    // Each domain is its own VLAN/network pool (see core/vlan.js, wld.dedicatedVLANs) —
    // ESXi management VMK IPs for a workload domain are not drawn from the management domain's pool.
    const perDomain = [
      { domain: MGMT_DOMAIN_LABEL, units: effectiveHostCount(mgmt), totalIps: effectiveHostCount(mgmt), totalFqdns: effectiveHostCount(mgmt) },
      ...workloadDomains.map(w => ({ domain: w.domainName, units: effectiveHostCount(w), totalIps: effectiveHostCount(w), totalFqdns: effectiveHostCount(w) })),
    ];
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'vcf-operations'(mgmt) {
    const enabled = !!mgmt.vcfOperations?.enabled;
    const ips = mgmt.vcfOperations?.mode === 'enterprise' ? 4 : 1;
    const units = enabled ? 1 : 0;
    return { units, totalIps: enabled ? ips : 0, totalFqdns: enabled ? ips : 0 };
  },
  'ops-collector'(mgmt, workloadDomains, project) {
    // Remote Collectors only exist in VCF 9.0 — VCF 9.1 replaces them with the Cloud Proxy
    // (see core/appliances.js: `if(!is91) for(...) apps.push(...vcf-ops-rc-...)`).
    if (isVcf91Plus(project?.vcfVersion)) return { units: 0, totalIps: 0, totalFqdns: 0 };
    const units = mgmt.vcfOperations?.enabled ? (mgmt.vcfOperations.remoteCollectorCount || 0) : 0;
    return { units, totalIps: units, totalFqdns: units };
  },
  'vcf-automation'(mgmt, workloadDomains, project) {
    const enabled = !!mgmt.vcfAutomation?.enabled;
    // 9.1: 7 IPs total = 1 Automation Endpoint VIP + 1 dedicated VCF Services Runtime IP + /29 node block
    // (5 IPs: 3 nodes + 2 buffer, see core/vlan.js `autoInMgmtVM`=6 which excludes the VIP), independent of HA/clustered mode.
    // 9.0: legacy VA-nodes logic (7 IPs clustered, 2 standalone) — unchanged.
    const ips = isVcf91Plus(project?.vcfVersion) ? 7 : (mgmt.vcfAutomation?.mode === 'clustered' ? 7 : 2);
    const units = enabled ? 1 : 0;
    return { units, totalIps: enabled ? ips : 0, totalFqdns: enabled ? 2 : 0 };
  },
  'avi-controller'(mgmt) {
    const units = mgmt.aviDeployed ? 1 : 0, n = aviControllerCount(mgmt) + 1;
    return { units, totalIps: units * n, totalFqdns: units * n, ipsPerUnit: n, fqdnsPerUnit: n };
  },
  'vna'(mgmt, workloadDomains, project) {
    const row = (domain, n) => ({ domain, units: n, totalIps: n, totalFqdns: n });
    const perDomain = [row(MGMT_DOMAIN_LABEL, vnaNodeCount(mgmt, project?.vcfVersion)), ...workloadDomains.map(w => row(w.domainName, vnaNodeCount(w, project?.vcfVersion)))].filter(d => d.units);
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'hcx-manager'(mgmt, workloadDomains) {
    const perDomain = [...(mgmt.hcxEnabled ? [MGMT_DOMAIN_LABEL] : []), ...workloadDomains.filter(w => w.hcxEnabled).map(w => w.domainName)].map(domain => ({ domain, units: 1, totalIps: 1, totalFqdns: 1 }));
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'avi-se'(mgmt, workloadDomains) {
    // Avi Service Engines are deployed per workload domain (own dedicated VIP network/VLAN —
    // see core/vlan.js 'AVI VIP Network' and the avi-se-* appliances in core/appliances.js).
    // Only the Controller cluster is centralized in the Management Domain (see 'avi-controller').
    const r = ref('avi-se');
    const wlds = workloadDomains.filter(w => w.aviEnabled);
    const perDomain = wlds.map(w => ({ domain: w.domainName, units: 1, totalIps: r.ipsPerUnit, totalFqdns: 0 }));
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'vks-supervisor'(mgmt, workloadDomains, project) {
    const r = ref('vks-supervisor');
    const wlds = workloadDomains.filter(w => w.vksEnabled);
    const mgmtVks = mgmt.vksEnabled || project?.scenario === 'vcf-automation-vks';
    const perDomain = [
      ...(mgmtVks ? [{ domain: MGMT_DOMAIN_LABEL, units: 1, totalIps: r.ipsPerUnit, totalFqdns: r.fqdnsPerUnit }] : []),
      ...wlds.map(w => ({ domain: w.domainName, units: 1, totalIps: r.ipsPerUnit, totalFqdns: r.fqdnsPerUnit })),
    ];
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'ssp'(mgmt, workloadDomains) {
    // 1:1:1 with an NSX Manager cluster — mirrors RULES['nsx-manager']'s shared-cluster
    // exclusion so domains on a shared NSX Manager (reusing another domain's SSP instance)
    // are not double-counted.
    const r = ref('ssp');
    const wlds = workloadDomains.filter(w => w.sspEnabled && wldHasOwnNsxManager(w));
    const mgmtSsp = mgmt.sspEnabled ? 1 : 0;
    const perDomain = [
      { domain: MGMT_DOMAIN_LABEL, units: mgmtSsp, totalIps: mgmtSsp * r.ipsPerUnit, totalFqdns: mgmtSsp * r.fqdnsPerUnit },
      ...wlds.map(w => ({ domain: w.domainName, units: 1, totalIps: r.ipsPerUnit, totalFqdns: r.fqdnsPerUnit })),
    ];
    return { ...sumPerDomain(perDomain), perDomain };
  },
  'license-hub'(mgmt, workloadDomains, project) {
    const units = needsLicenseHub(mgmt, workloadDomains) ? 1 : 0;
    const [ips, fqdns] = isVcf91Plus(project?.vcfVersion) ? [3, 2] : [9, 1];
    return { units, totalIps: units * ips, totalFqdns: units * fqdns, ipsPerUnit: ips, fqdnsPerUnit: fqdns };
  },
  'cloud-proxy'(mgmt, workloadDomains, project) {
    // 9.1-only, single fixed appliance replacing Remote Collectors (see core/appliances.js:
    // `if(is91&&mgmt.vcfOperations.cloudProxyEnabled) apps.push(...vcf-ops-cloud-proxy-01...)`).
    const r = ref('cloud-proxy');
    const units = (isVcf91Plus(project?.vcfVersion) && mgmt.vcfOperations?.enabled && mgmt.vcfOperations?.cloudProxyEnabled) ? 1 : 0;
    return { units, totalIps: units * r.ipsPerUnit, totalFqdns: units * r.fqdnsPerUnit };
  },
  'ops-for-logs'(mgmt, workloadDomains, project) {
    const enabled = !!mgmt.vcfOperationsForLogs?.enabled;
    if (!enabled) return { units: 0, totalIps: 0, totalFqdns: 0 };
    let n;
    if (isVcf91Plus(project?.vcfVersion)) {
      // 9.1+: 1 FQDN + 1 IP outside the runtime pool; its node IPs are counted in 'vcf-mgmt-services' (pool).
      n = 1;
    } else {
      // 9.0: 1 master + workers (clustered) + 1 UI VIP + 1 ILB VIP (if integratedLBVIP) —
      // mirrors core/vlan.js `logsInMgmtVM`/line ~134.
      const logs = mgmt.vcfOperationsForLogs;
      n = logs.mode === 'clustered' ? 1 + logs.workerCount + (logs.integratedLBVIP ? 2 : 1) : 1;
    }
    return { units: 1, totalIps: n, totalFqdns: n };
  },
  'ops-for-networks'(mgmt) {
    // Platform VM(s) + Collector(s), each individually addressed with its own IP and FQDN —
    // mirrors core/appliances.js (`platformNodeCount` loop + `collectorCount` loop), same in 9.0/9.1.
    const enabled = !!mgmt.vcfOperationsForNetworks?.enabled;
    if (!enabled) return { units: 0, totalIps: 0, totalFqdns: 0 };
    const n = mgmt.vcfOperationsForNetworks.platformNodeCount + mgmt.vcfOperationsForNetworks.collectorCount;
    return { units: n, totalIps: n, totalFqdns: n };
  },
};

/**
 * @param {object} project - global project settings.
 * @param {object} mgmt - managementDomain state.
 * @param {object[]} workloadDomains - array of workload domain objects.
 * @returns {{components: Array<{id:string,label:string,scope:string,ipsPerUnit:number,fqdnsPerUnit:number,units:number,totalIps:number,totalFqdns:number,present:boolean,notes:string,perDomain?:Array}>, totalIps:number, totalFqdns:number}}
 */
export function computeComponentRequirements(project, mgmt, workloadDomains) {
  const components = COMPONENT_REFERENCE.map(r => {
    const rule = RULES[r.id];
    const { units, totalIps, totalFqdns, perDomain, ipsPerUnit = r.ipsPerUnit, fqdnsPerUnit = r.fqdnsPerUnit } = rule(mgmt, workloadDomains, project);
    return {
      // ops-for-logs: "Log Management" in 9.1+ (field feedback v1.30.0)
      id: r.id, label: r.id === 'ops-for-logs' ? logsLabel(project?.vcfVersion) : r.label, scope: r.scope,
      ipsPerUnit, fqdnsPerUnit,
      units, totalIps, totalFqdns,
      present: units > 0,
      notes: r.notes,
      ...(perDomain ? { perDomain } : {}),
    };
  });
  return {
    components,
    totalIps: components.reduce((s, c) => s + c.totalIps, 0),
    totalFqdns: components.reduce((s, c) => s + c.totalFqdns, 0),
  };
}
