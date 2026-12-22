// Domain/ID helpers, default workload-domain factory, and the static VCF-component IP/FQDN reference table.

import { DEFAULT_PROJECT, DEFAULT_MGMT, isStretchedTopology } from './data.js?v=1.34.0';

export function newId(){return 'id-'+Math.random().toString(36).slice(2);}

export function defaultWorkloadDomain(index){
  return {id:newId(),domainName:`WLD-${String(index).padStart(2,'0')}`,hostCount:3,nsxEnabled:true,nsxManagerMode:'standalone',edgeRequired:false,edgeNodeCount:2,vpcMode:'full-stack',vpcConnectivity:'centralized',vpcExternalIPs:16,vnaNodeCount:0,hcxEnabled:false,deployMode:'deploy',importVcVersion:'9.1',importVcLocation:'self',importNsx:'new',importOverlay:'no-tep',importEsxVersion:'same',importVcNetwork:'same',importMgmtVmkPerHost:1,importVmotionVmkPerHost:1,importTwoNodeWitness:false,importSharedNsxFrom:'mgmt',importSharedNsxVersion:'9.1',importEdgeSync:false,importChecklist:{},vksEnabled:false,vksLBType:'nsx-lb',aviEnabled:false,domainRole:'standard-vi',tepInterfacesPerHost:2,dedicatedVLANs:true,sharedEdgeUplinks:false,serviceNetworksRequired:false,additionalServices:[],vksVPCs:[],storageType:'vsan-esa',sspEnabled:false,topologyMode:'single-site',az1HostCount:3,az2HostCount:3,witnessDedicatedVsanVmk:false,azNetworks:{hostMgmt:'per-az',vmotion:'per-az',vsan:'per-az',hostTep:'per-az'},notes:''};
}

// True when a saved state holds nothing the user entered: default domains, no address, no name. The version, generated ids
// and unused AZ counts are ignored. Such an autosave restarts on the latest VCF version (index.html restoreAutosave).
export function isBlankState(s){
  const rows=[...(s.vlans||[]),...(s.appliances||[]),...(s.vips||[]),...(s.hosts||[])];
  if(rows.some(r=>r.vlanId||r.cidr||r.gateway||r.rangeStart||r.rangeEnd||r.ipAddress||r.fqdn)) return false;
  const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
  const same=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b));
  const domain=(d,def)=>{ const x={...def,...d,id:''}; if(!isStretchedTopology(x.topologyMode)) x.az1HostCount=x.az2HostCount=0; return x; };
  const project=p=>({...DEFAULT_PROJECT,...p,vcfVersion:'',_fqdnSuffixAuto:'',workloadDomainCount:1});
  const w=s.workloadDomains||[], def=defaultWorkloadDomain(1);
  return same(project(s.project),project({})) && same(domain(s.managementDomain,DEFAULT_MGMT),domain({},DEFAULT_MGMT))
    && w.length===1 && same(domain(w[0],def),domain({},def));
}

// Baseline per-component IP/FQDN figures sourced from VCF91-PrequisIP-FQDN.pptx (reference design:
// 1 Mgmt Domain + 2 Workload Domains, 4 ESXi hosts each, VKS + Avi enabled). Consumed by
// computeComponentRequirements() in components.js, which derives actual unit counts per project config.
export const COMPONENT_REFERENCE = [
  { id:'vcf-mgmt-services', label:'VCF Management Services',      scope:'mgmt-domain',      ipsPerUnit:16, fqdnsPerUnit:4, notes:'9.1: Fleet / Instance / Services Runtime / Identity Broker FQDNs, each with its own IP outside the services runtime node pool, + the pool itself (min 12 IPs, 30 recommended, grows with Log Management and Real-time Metrics) — computed by core/mgmtservices.js. 9.0: single Fleet appliance.' },
  { id:'sddc-manager',      label:'SDDC Manager',                 scope:'mgmt-domain',      ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Mgmt Domain only, reachable from all WLDs' },
  { id:'license-server',    label:'License Server',               scope:'mgmt-domain',      ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Centralized license keys for the whole VCF Fleet' },
  { id:'vcenter',           label:'vCenter Server',                scope:'per-domain',       ipsPerUnit:1,  fqdnsPerUnit:1, notes:'One per domain (Mgmt + each WLD)' },
  { id:'nsx-manager',       label:'NSX Manager Cluster',           scope:'per-domain',       ipsPerUnit:4,  fqdnsPerUnit:4, notes:'3 nodes + VIP per domain (clustered mode)' },
  { id:'nsx-edge',          label:'NSX Edge Nodes',                scope:'per-edge-cluster', ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Mgmt IP per edge node; TEP + 2x /31 uplink transit subnets allocated separately via per-domain VLAN pools (see core/vlan.js)' },
  { id:'esxi-host',         label:'ESXi Hosts',                    scope:'per-host',         ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Management VMK only' },
  { id:'vcf-operations',    label:'VCF Operations',                scope:'mgmt-domain',      ipsPerUnit:4,  fqdnsPerUnit:4, notes:'3-node cluster + VIP (enterprise mode)' },
  { id:'ops-collector',     label:'Operations Collector',          scope:'per-site',         ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Per remote site / remote data collector' },
  { id:'vcf-automation',    label:'VCF Automation',                scope:'mgmt-domain',      ipsPerUnit:7,  fqdnsPerUnit:2, notes:'9.0: Runtime + VIP FQDNs (clustered mode). 9.1: 7 IPs total = 1 Automation Endpoint VIP + 1 dedicated VCF Services Runtime IP + /29 node block (5 IPs: 3 nodes + 2 buffer); 2 FQDNs = Automation Endpoint (=VIP) + dedicated VCF Services Runtime, independent of HA mode. Confirmed by Broadcom TechDocs (Network Design Options, VCF 9.1).' },
  { id:'avi-controller',    label:'Avi LB Controller Cluster',     scope:'mgmt-domain',      ipsPerUnit:4,  fqdnsPerUnit:4, notes:'3 controllers (or 1) + 1 cluster VIP. Broadcom only requires the FQDN of the VIP; node FQDNs are optional. With one controller the VIP is inferred from the "one IP for the VIP and one per node" rule.' },
  { id:'vna',               label:'Virtual Network Appliance (VNA)', scope:'per-domain',     ipsPerUnit:1,  fqdnsPerUnit:1, notes:'9.1+ — stateful services (NAT, load balancing, DHCP) of a Distributed Transit Gateway: 1 IP + 1 FQDN per node, 2 nodes for a cluster. Network: planned on Management VM Network — the P&P workbook is contradictory (VM Management / ESX Management), confirm it with Broadcom.' },
  { id:'hcx-manager',       label:'HCX Manager',                   scope:'per-domain',       ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Optional — 1 IP + 1 FQDN per domain. HCX Interconnect / Network Extension appliances use their own network profiles, not planned here.' },
  { id:'avi-se',            label:'Avi Service Engines',           scope:'per-domain',       ipsPerUnit:16, fqdnsPerUnit:0, notes:'One /28 SE pool (~14 usable) per workload domain with Avi enabled, no FQDNs' },
  { id:'vks-supervisor',    label:'vSphere Supervisor / VKS',      scope:'per-domain',       ipsPerUnit:5,  fqdnsPerUnit:1, notes:'Control plane IPs + 1 API endpoint FQDN' },
  { id:'ssp',               label:'Security Services Platform (SSP)', scope:'per-domain',    ipsPerUnit:15, fqdnsPerUnit:3, notes:'1 SSPI installer (1 IP) + SSP instance: 3 controllers + minimum 4 workers (Node IP Pool 9 IPs, per Broadcom\'s documented 4-worker minimum, decision SEC-SSP-NET-004/SEC-SSP-CFG-008) + contiguous Service IP Pool 5 IPs = 15 IPs. For reference, Broadcom also documents a max scale-out figure of 24 IPs for 10 workers (1 + 15 + 8) — not the default modeled here. 1:1:1 with an NSX Manager cluster — shown per-domain as a simplification; domains on shared NSX (nsxManagerMode=shared) reuse another domain\'s SSP and are not double-counted. 3 FQDNs: SSP Installer, SSP Instance (NSX metrics ingestion), SSP Messaging (flow data). Note: enabling vDefend Advanced Threat Prevention adds a 5th worker node and additional IPs, not reflected in this baseline figure.' },
  { id:'license-hub',       label:'License Hub (vDefend + Avi)',   scope:'mgmt-domain',      ipsPerUnit:3,  fqdnsPerUnit:2, notes:'Deployed once per VCF Fleet, in the management domain of the first instance, on the VM Management network. 9.1+ (License Hub 2.0): 3 IPs = 1 management IP + a pool of 2 contiguous IPs; 2 FQDNs = appliance (management IP) + Kafka (second IP of the pool); FQDNs and IPs cannot be changed after deployment. 9.0: Controller + Worker (Node Pool 4 + Service Pool 4) + Installer = 9 IPs, 1 FQDN assumed.' },
  { id:'cloud-proxy',       label:'VCF Operations Cloud Proxy',    scope:'mgmt-domain',      ipsPerUnit:1,  fqdnsPerUnit:1, notes:'9.1 only — replaces Remote Collectors. 1 fixed appliance (vcf-ops-cloud-proxy-01), 1 FQDN required per Broadcom TechDocs VCF 9.1.' },
  { id:'ops-for-logs',      label:'VCF Operations for Logs',       scope:'mgmt-domain',      ipsPerUnit:1,  fqdnsPerUnit:1, notes:'9.0: 1 master + workers (clustered mode) + 1 UI VIP + 1 ILB VIP (if integratedLBVIP) — formula mirrored from core/vlan.js. 9.1: Log Management is a VCF services runtime service (no appliance) — 1 FQDN + 1 IP outside the runtime node pool; its 6 node IPs (+1 per extra small/medium replica, +2 per large one) are counted in the VCF Management Services pool (core/mgmtservices.js).' },
  { id:'ops-for-networks',  label:'VCF Operations for Networks',   scope:'mgmt-domain',      ipsPerUnit:1,  fqdnsPerUnit:1, notes:'Platform VM(s) + Collector(s), each individually addressed with its own IP and FQDN — see core/appliances.js (platformNodeCount + collectorCount, both configurable). Same formula in VCF 9.0 and 9.1.' },
];
