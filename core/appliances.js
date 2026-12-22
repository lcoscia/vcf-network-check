// Pure appliance/component domain logic: builds management/workload appliance inventories.

import { isVcf91Plus, hasVsanWitness, isImportWld, wldHasOwnNsxManager, wldNsxManagerExisting, wldInfraVlan, wldVcenterVlan, wldHasEdge, wldHasWitness, isTwoNodeImport, vnaNodeCount, aviControllerCount, needsLicenseHub, DEFAULT_PROJECT } from './data.js?v=1.34.0';

const VNA_NOTE=(i,n)=>`VNA node ${i} of ${n} (NAT / load balancing / DHCP of the Distributed Transit Gateway). Network to confirm: the P&P workbook is contradictory (VM Management / ESX Management).`;

// ── APPLIANCE ENGINE ────────────────────────────────────────────
let _appId=0;
export function resetAppCounter(){_appId=0;}
export function mkApp(name,type,domain,vlan,staticIP,vipReq,fqdnReq,notes){
  return {id:`appliance-${++_appId}`,applianceName:name,applianceType:type,domain,vlan,staticIPRequired:staticIP,vipRequired:vipReq,fqdnRequired:fqdnReq,notes,ipAddress:'',fqdn:''};
}

export function buildManagementAppliances(mgmt,project,t=k=>k,workloadDomains=[]){
  resetAppCounter();
  const apps=[];
  const domain='Management Domain';
  const is91=isVcf91Plus(project.vcfVersion);
  const fleetDedicated=['dedicated-fleet-vlan','nsx-vlan-segment','nsx-overlay-segment'].includes(mgmt.fleetPlacement);
  const isOverlayModel=mgmt.fleetPlacement==='nsx-overlay-segment';
  // Broadcom VCF 9.1 official Dedicated VLAN + NSX Overlay Segment model: Fleet Appliance / VCF Mgmt Services
  // Instance / VCF Services Runtime / Identity Broker are Day-0 components and always resolve to the dedicated
  // VLAN — NEVER the overlay segment, regardless of fleetPlacement. Mirrors core/vlan.js and core/vips.js.
  const dedicatedVLANName=isOverlayModel?'VCF Management Dedicated VLAN':mgmt.fleetPlacement==='nsx-vlan-segment'?'Fleet NSX VLAN Segment':(is91?'VCF Management Services Runtime':'Fleet Network');
  // VCF Operations / VCF Automation / License Server / VCF Operations for Networks are Day-2 components that move
  // to the overlay segment in nsx-overlay-segment mode.
  const overlayVLANName='Fleet NSX Overlay Segment';
  const fleetVLAN=fleetDedicated?dedicatedVLANName:'Management VM Network';
  function platVLAN(req,name){if(req)return name;if(!fleetDedicated)return 'Management VM Network';return isOverlayModel?overlayVLANName:dedicatedVLANName;}

  apps.push(mkApp('sddc-manager-01','SDDC Manager',domain,'Management VM Network',true,false,true,'Primary SDDC Manager.'));
  apps.push(mkApp('vcenter-mgmt-01','vCenter Server',domain,'Management VM Network',true,false,true,'Management Domain vCenter.'));

  // vSAN Witness only for vSAN stretched — a vMSC relies on the array vendor's tiebreaker (mirrors core/vlan.js).
  if(hasVsanWitness(mgmt.topologyMode)){
    if(mgmt.witnessDedicatedVsanVmk){
      apps.push(mkApp('vsan-witness-mgmt','vSAN Witness Appliance (vmk0 — Management)',domain,'vSAN Witness Traffic — Witness Appliance',true,false,true,'Witness Host management interface. Independent 3rd site — not part of AZ1/AZ2 host count.'));
      apps.push(mkApp('vsan-witness-vsan','vSAN Witness Appliance (vmk1 — vSAN Witness Traffic)',domain,'vSAN Witness Traffic — Witness Appliance',true,false,true,'Dedicated witness traffic interface (vmk1). Requires independent L3 path to both AZ1 and AZ2.'));
    } else {
      apps.push(mkApp('vsan-witness-mgmt','vSAN Witness Appliance',domain,'vSAN Witness Traffic — Witness Appliance',true,false,true,'Witness Host — shared vmk0 for management + witness traffic. Independent 3rd site, not part of AZ1/AZ2 host count.'));
    }
  }

  const nsxCount=mgmt.nsxManagerMode==='clustered'?3:1;
  for(let i=1;i<=nsxCount;i++) apps.push(mkApp(`nsx-manager-mgmt-0${i}`,'NSX Manager',domain,'Management VM Network',true,i===1,true,`NSX Manager node ${i} of ${nsxCount}.`));
  // C14: VIP NSX Manager réservée dans tous les modes (Simple + HA) pour permettre un futur scale-out HA sans ré-IP — confirmé par la table officielle des exigences IP/FQDN NSX Manager (Broadcom TechDocs VCF 9.1).
  // Cette règle métier est désormais documentée et implémentée uniquement dans core/vips.js (buildManagementVIPs) — aucun code dupliqué ici.

  if(is91){
    apps.push(mkApp('fleet-01',`Fleet Appliance (VCF ${project.vcfVersion})`,domain,fleetVLAN,true,false,true,t('app.fleet_91',{placement:mgmt.fleetPlacement})));
    apps.push(mkApp('mgmt-instance-01','VCF Mgmt Services Instance',domain,fleetVLAN,true,false,true,t('app.instance_91')));
    apps.push(mkApp('vcf-svc-runtime','VCF Services Runtime',domain,fleetVLAN,true,false,true,t('app.svc_runtime')));
  } else {
    apps.push(mkApp('fleet-01','Fleet Appliance (VCF 9.0)',domain,fleetVLAN,true,false,true,t('app.fleet_90',{placement:mgmt.fleetPlacement})));
  }

  if(mgmt.nsxEdgeDeployed){
    for(let i=1;i<=mgmt.nsxEdgeNodeCount;i++) apps.push(mkApp(`nsx-edge-mgmt-0${i}`,'NSX Edge Node',domain,'Management VM Network',true,false,true,`Edge node ${i}: eth0→Mgmt VM Net, TEP→NSX Edge TEP, fp-eth0/1→Uplink 1/2.`));
  }
  if(mgmt.aviDeployed){
    const ac=aviControllerCount(mgmt);
    for(let i=1;i<=ac;i++) apps.push(mkApp(`avi-controller-0${i}`,'AVI Controller',domain,'Management VM Network',true,i===1,true,`AVI Controller node ${i} of ${ac}. Node FQDN optional: Broadcom only requires the cluster VIP FQDN.`));
  }

  if(mgmt.sspEnabled){
    apps.push(mkApp('ssp-installer-01','SSP Installer (SSPI)',domain,'Management VM Network',true,false,true,'Security Services Platform Installer appliance.'));
    apps.push(mkApp('ssp-node-pool','SSP Node Pool (3 controllers + workers)',domain,'SSP Network',true,false,false,'Pool of 9 IPs (3 controllers + minimum 4 workers, per Broadcom\'s documented 4-worker minimum) — not itemized IP by IP.'));
    apps.push(mkApp('ssp-service-pool','SSP Service IP Pool',domain,'SSP Network',true,true,true,'Contiguous pool of 5 IPs: SSP Instance (NSX metrics ingestion) + SSP Messaging (flow data).'));
  }
  const vna=vnaNodeCount(mgmt,project.vcfVersion);
  for(let i=1;i<=vna;i++) apps.push(mkApp(`vna-mgmt-0${i}`,'Virtual Network Appliance',domain,'Management VM Network',true,false,true,VNA_NOTE(i,vna)));
  if(mgmt.hcxEnabled) apps.push(mkApp('hcx-manager-mgmt-01','HCX Manager',domain,'Management VM Network',true,false,true,'HCX Manager paired with the Management Domain vCenter.'));
  if(needsLicenseHub(mgmt,workloadDomains)&&is91){
    // License Hub 2.0: one appliance + a pool of 2 contiguous IPs; the Kafka FQDN resolves to the second one.
    apps.push(mkApp('license-hub-01','License Hub Appliance',domain,'Management VM Network',true,false,true,'License Hub 2.0 (vDefend + Avi) — one per Fleet. Management IP. FQDNs and IPs cannot be changed after deployment.'));
    apps.push(mkApp('license-hub-pool-01','License Hub Service Pool (1st IP)',domain,'Management VM Network',true,false,false,'First of the 2 contiguous IPs of the service pool — no DNS record.'));
    apps.push(mkApp('license-hub-kafka-01','License Hub Service Pool (2nd IP — Kafka)',domain,'Management VM Network',true,false,true,'Second IP of the service pool (first IP + 1): the Kafka FQDN must resolve to it.'));
  } else if(needsLicenseHub(mgmt,workloadDomains)){
    apps.push(mkApp('license-hub-controller','License Hub Controller',domain,'Management VM Network',true,false,true,'Licenses vDefend + Avi subscriptions — deployed once per Fleet.'));
    apps.push(mkApp('license-hub-worker','License Hub Worker',domain,'Management VM Network',true,false,false,'Worker node of the License Hub cluster.'));
    apps.push(mkApp('license-hub-installer','License Hub Installer',domain,'Management VM Network',true,false,true,'Temporary installer — IP from a subnet with L2/L3 connectivity to the License Hub pool.'));
  }

  if(mgmt.vcfOperations.enabled){
    const opsVLAN=platVLAN(mgmt.vcfOperations.requiresDedicatedVLAN,'VCF Operations Network');
    const nc=mgmt.vcfOperations.mode==='enterprise'?3:1;
    for(let i=1;i<=nc;i++) apps.push(mkApp(`vcf-ops-${String(i).padStart(2,'0')}`,nc===1?'VCF Operations Node':i===1?'VCF Operations Master Node':'VCF Operations Replica Node',domain,opsVLAN,true,false,true,`VCF Operations node ${i}${nc>1?' of '+nc:''}.`));
    if(!is91) for(let r=1;r<=mgmt.vcfOperations.remoteCollectorCount;r++) apps.push(mkApp(`vcf-ops-rc-${String(r).padStart(2,'0')}`,'VCF Operations Remote Collector',domain,'Management VM Network',true,false,true,t('app.rc_note',{r})));
    if(is91&&mgmt.vcfOperations.cloudProxyEnabled) apps.push(mkApp('vcf-ops-cloud-proxy-01','VCF Operations Cloud Proxy',domain,'Management VM Network',true,false,true,t('app.cloud_proxy')));
    // License Server is deployed along with VCF Operations — it follows VCF Operations' VLAN (Day-2 overlay
    // segment in nsx-overlay-segment mode when VCF Operations has no explicit dedicated VLAN of its own).
    if(mgmt.vcfOperations.licenseServerEnabled) apps.push(mkApp('vcf-license-server-01','VCF License Server',domain,opsVLAN,true,false,true,t('app.license_server')));
  }

  if(mgmt.vcfOperationsForLogs.enabled){
    // 9.1+: Log Management is a VCF services runtime service, not an appliance — its single FQDN/IP is the
    // 'VCF Log Management VIP' row (core/vips.js) and its node IPs come from the runtime pool (core/mgmtservices.js).
    if(!is91){
      // VCF 9.0 — architecture master + workers classique
      const lVLAN=platVLAN(mgmt.vcfOperationsForLogs.requiresDedicatedVLAN,'VCF Operations for Logs Network');
      apps.push(mkApp('vcf-logs-master-01','VCF Ops for Logs Master',domain,lVLAN,true,false,true,'Master node.'));
      if(mgmt.vcfOperationsForLogs.mode==='clustered'){
        for(let w=1;w<=mgmt.vcfOperationsForLogs.workerCount;w++) apps.push(mkApp(`vcf-logs-worker-${String(w).padStart(2,'0')}`,'VCF Ops for Logs Worker',domain,lVLAN,true,false,true,`Worker node ${w}.`));
      }
    }
  }

  if(mgmt.vcfOperationsForNetworks.enabled){
    const nVLAN=platVLAN(mgmt.vcfOperationsForNetworks.requiresDedicatedVLAN,'VCF Operations for Networks Network');
    for(let p=1;p<=mgmt.vcfOperationsForNetworks.platformNodeCount;p++) apps.push(mkApp(`vcf-nets-platform-${String(p).padStart(2,'0')}`,'VCF Ops for Networks Platform VM',domain,nVLAN,true,false,true,`Platform VM ${p}.`));
    for(let c=1;c<=mgmt.vcfOperationsForNetworks.collectorCount;c++) apps.push(mkApp(`vcf-nets-collector-${String(c).padStart(2,'0')}`,'VCF Ops for Networks Collector',domain,'Management VM Network',true,false,true,`Collector ${c} — instance-level, always in Mgmt VM Network.`));
  }

  if(mgmt.vcfAutomation.enabled){
    // Follows the same placement logic as VCF Operations / Ops for Networks / Identity Broker (platVLAN):
    // Management VM Network when fleetPlacement is Shared, the dedicated Fleet/Runtime VLAN when it's Dedicated
    // VLAN (Broadcom VCF-MGMT-DV-NET-REQD-001: Automation/Operations/Networks/License Server all join the same
    // dedicated VLAN as Fleet/Instance/Runtime, Day-0, no API step) — or the NSX overlay segment in overlay mode
    // (unchanged: platVLAN already resolves to overlayVLANName there). requiresDedicatedVLAN still forces its own
    // separate VLAN if explicitly set (legacy compatibility — no UI control exposes this, see core/vlan.js).
    const aVLAN=platVLAN(mgmt.vcfAutomation.requiresDedicatedVLAN,'VCF Automation Network');
    if(is91){
      // 9.1: 1 dedicated Automation FQDN (endpoint/VIP) + 1 dedicated VCF Services Runtime FQDN. Nodes (/29 block) without individual DNS.
      apps.push(mkApp('vcf-automation-01','VCF Automation',domain,aVLAN,true,false,true,t('app.auto_91')));
      // 9.1: dedicated VCF Services Runtime for Automation — separate FQDN + IP from the VIP above (Broadcom-confirmed, additive, no overlap).
      apps.push(mkApp('vcf-automation-svcruntime-01','VCF Services Runtime (Automation)',domain,aVLAN,true,false,true,t('app.auto_svcruntime_91')));
      // 9.1: no separate vcf-auto-vip — the Automation FQDN IS the VIP endpoint.
      if(mgmt.vcfAutomation.orchestratorMode==='standalone'){
        const vrc=mgmt.vcfAutomation.orchestratorNodeCount;
        for(let r=1;r<=vrc;r++) apps.push(mkApp(`vcf-vro-${String(r).padStart(2,'0')}`,'VCF Operations Orchestrator (vRO)',domain,aVLAN,true,false,true,`vRO node ${r} of ${vrc} — VM appliance (encore VM-based en 9.1).`));
      }
    } else {
      // VCF 9.0 — VA nodes classiques
      const vc=mgmt.vcfAutomation.mode==='clustered'?4:1;
      for(let v=1;v<=vc;v++){
        const isUpgrade=mgmt.vcfAutomation.mode==='clustered'&&v===4;
        apps.push(mkApp(`vcf-auto-va-${String(v).padStart(2,'0')}`,isUpgrade?'VCF Automation VA (upgrade/patching)':mgmt.vcfAutomation.mode==='clustered'?`VCF Automation VA (node ${v} of 3 active)`:'VCF Automation VA',domain,aVLAN,true,false,true,isUpgrade?'Node 4: reserved for upgrade/patching.':`VA node ${v}.`));
      }
      if(mgmt.vcfAutomation.orchestratorMode==='standalone'){
        const vrc=mgmt.vcfAutomation.orchestratorNodeCount;
        for(let r=1;r<=vrc;r++) apps.push(mkApp(`vcf-vro-${String(r).padStart(2,'0')}`,'VCF Automation Orchestrator (vRO)',domain,aVLAN,true,false,true,`Standalone vRO node ${r} of ${vrc}.`));
      }
    }
  }

  if(mgmt.vcfIdentityBroker.enabled){
    if(mgmt.vcfIdentityBroker.mode==='embedded'){
      apps.push(mkApp('vcf-identity-broker-embedded','VCF Identity Broker (Embedded)',domain,'Management VM Network',false,false,false,t('app.ib_embedded')));
    } else if(is91){
      // 9.1 — Identity Broker is a service within VCF Services Runtime (no separate VMs); its IP is allocated from the Services Runtime block, so it follows the Fleet/Runtime VLAN placement
      const ibVLAN=mgmt.vcfIdentityBroker.requiresDedicatedVLAN?'VCF Identity Broker Network':fleetVLAN;
      apps.push(mkApp('vcf-identity-broker-01','VCF Identity Broker',domain,ibVLAN,true,false,true,t('app.ib_91')));
    } else {
      // VCF 9.0 — VM appliances classiques
      const ibVLAN=mgmt.vcfIdentityBroker.requiresDedicatedVLAN?'VCF Identity Broker Network':'Management VM Network';
      const ibc=mgmt.vcfIdentityBroker.haEnabled?3:1;
      for(let b=1;b<=ibc;b++) apps.push(mkApp(`vcf-identity-broker-${String(b).padStart(2,'0')}`,mgmt.vcfIdentityBroker.haEnabled?`VCF Identity Broker (node ${b} of ${ibc})`:'VCF Identity Broker',domain,ibVLAN,true,false,true,`Identity Broker appliance ${b}.`));
    }
  }

  if(mgmt.vksEnabled||project.scenario==='vcf-automation-vks') apps.push(mkApp('vks-supervisor','VKS Supervisor Cluster',domain,'VKS Infrastructure',true,false,true,'5 IPs (recommended contiguous block): 3 control plane VMs + 1 floating + 1 patching. Workload network, AVI VIP pool, ingress/egress CIDR and pod CIDR are separate additional requirements.'));

  mgmt.additionalServices.forEach(svc=>{
    const sVLAN=svc.requiresDedicatedVLAN?`${svc.name} Network`:'Management VM Network';
    for(let i=1;i<=svc.applianceCount;i++) apps.push(mkApp(`${svc.name.toLowerCase().replace(/\s/g,'-')}-0${i}`,svc.name,domain,sVLAN,true,false,true,svc.notes||`Appliance ${i}.`));
  });

  return apps;
}

export function buildWorkloadAppliances(wld,t=k=>k,project=DEFAULT_PROJECT){
  const apps=[];
  const domain=wld.domainName;
  const imp=isImportWld(wld), infra=wldInfraVlan(wld);
  if(imp){
    const vc=mkApp(`vcenter-${domain.toLowerCase()}-01`,'vCenter Server',domain,wldVcenterVlan(wld),true,false,true,`Existing vCenter ${wld.importVcVersion} imported as ${domain} — keeps its current FQDN and IP.`);
    vc.existing=true; apps.push(vc);
  } else apps.push(mkApp(`vcenter-${domain.toLowerCase()}-01`,'vCenter Server',domain,'Management VM Network',true,false,true,`vCenter for ${domain}. IP in Mgmt Domain Mgmt VM Network.`));

  const firstWitness=apps.length;
  if(wldHasWitness(wld)){
    if(wld.witnessDedicatedVsanVmk){
      apps.push(mkApp(`vsan-witness-${domain.toLowerCase()}-mgmt`,'vSAN Witness Appliance (vmk0 — Management)',domain,'vSAN Witness Traffic — Witness Appliance',true,false,true,`Witness Host management interface for ${domain}. Independent 3rd site — not part of AZ1/AZ2 host count.`));
      apps.push(mkApp(`vsan-witness-${domain.toLowerCase()}-vsan`,'vSAN Witness Appliance (vmk1 — vSAN Witness Traffic)',domain,'vSAN Witness Traffic — Witness Appliance',true,false,true,`Dedicated witness traffic interface (vmk1) for ${domain}. Requires independent L3 path to both AZ1 and AZ2.`));
    } else {
      apps.push(mkApp(`vsan-witness-${domain.toLowerCase()}`,'vSAN Witness Appliance',domain,'vSAN Witness Traffic — Witness Appliance',true,false,true,`Witness Host for ${domain} — shared vmk0 for management + witness traffic. ${isTwoNodeImport(wld)?'Two-node vSAN cluster.':'Independent 3rd site, not part of AZ1/AZ2 host count.'}`));
    }
    if(imp) apps.slice(firstWitness).forEach(a=>{a.existing=true;});
  }

  if(wldHasOwnNsxManager(wld)){
    const nc=wld.nsxManagerMode==='clustered'?3:1, ex=wldNsxManagerExisting(wld);
    for(let i=1;i<=nc;i++){
      const note=!imp?`NSX Mgr ${i}/${nc} for ${domain}. IP in Mgmt Domain Mgmt VM Network.`
        :ex?`Existing NSX Mgr ${i}/${nc} registered with the imported vCenter — keeps its FQDN and IP.`
        :`NSX Mgr ${i}/${nc} deployed by the import of ${domain} (FQDN in forward + reverse DNS before the import).`;
      const a=mkApp(`nsx-manager-${domain.toLowerCase()}-0${i}`,'NSX Manager',domain,imp?infra:'Management VM Network',true,i===1,true,note);
      if(ex) a.existing=true; apps.push(a);
    }
  }
  // Import: no Edge is deployed by the import itself — Edges of an already-registered NSX are existing (synced into the
  // VCF inventory with importEdgeSync), otherwise they are a Day-2 deployment after the import.
  if(wldHasEdge(wld)){
    const ex=imp&&wld.importNsx==='existing';
    for(let i=1;i<=wld.edgeNodeCount;i++){
      const a=mkApp(`nsx-edge-${domain.toLowerCase()}-0${i}`,'NSX Edge Node',domain,'VM / Application Network',true,false,true,ex?`Existing Edge node ${i} of the imported NSX${wld.importEdgeSync?' — synced into the VCF inventory (passwords reset)':''}.`:imp?`Edge node ${i}: Day-2 deployment after the import (not deployed by the import).`:`Edge node ${i}: eth0→VM/App Net, TEP→Edge TEP, fp-eth0/1→Uplink 1/2.`);
      if(ex) a.existing=true; apps.push(a);
    }
  }
  const vna=vnaNodeCount(wld,project.vcfVersion);
  for(let i=1;i<=vna;i++) apps.push(mkApp(`vna-${domain.toLowerCase()}-0${i}`,'Virtual Network Appliance',domain,'Management VM Network',true,false,true,VNA_NOTE(i,vna)));
  if(wld.hcxEnabled) apps.push(mkApp(`hcx-manager-${domain.toLowerCase()}-01`,'HCX Manager',domain,infra,true,false,true,`HCX Manager paired with the ${domain} vCenter.`));
  if(wld.aviEnabled){
    apps.push(mkApp(`avi-se-${domain.toLowerCase()}-01`,'AVI Service Engine',domain,'AVI VIP Network',true,false,false,`AVI SE for ${domain}.`));
    apps.push(mkApp(`avi-se-${domain.toLowerCase()}-02`,'AVI Service Engine',domain,'AVI VIP Network',true,false,false,'AVI SE pair for HA.'));
  }
  if(wld.vksEnabled) apps.push(mkApp(`vks-supervisor-${domain.toLowerCase()}`,'VKS Supervisor',domain,'VKS Infrastructure',true,false,true,`VKS Supervisor for ${domain}.`));
  if(wld.sspEnabled&&wldHasOwnNsxManager(wld)){
    apps.push(mkApp(`ssp-node-pool-${domain.toLowerCase()}`,'SSP Node Pool (3 controllers + workers)',domain,'SSP Network',true,false,false,`Pool of 9 IPs for ${domain} (3 controllers + minimum 4 workers, per Broadcom's documented 4-worker minimum).`));
    apps.push(mkApp(`ssp-service-pool-${domain.toLowerCase()}`,'SSP Service IP Pool',domain,'SSP Network',true,true,true,`Contiguous pool of 5 IPs for ${domain}: SSP Instance (NSX metrics ingestion) + SSP Messaging (flow data).`));
  }
  wld.additionalServices.forEach(svc=>{
    const sVLAN=svc.requiresDedicatedVLAN?`${svc.name} Network`:'VM / Application Network';
    for(let i=1;i<=svc.applianceCount;i++) apps.push(mkApp(`${svc.name.toLowerCase().replace(/\s/g,'-')}-${domain.toLowerCase()}-0${i}`,svc.name,domain,sVLAN,true,false,true,svc.notes||''));
  });
  return apps;
}
