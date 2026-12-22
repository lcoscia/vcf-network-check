// Pure VIP domain logic: builds management/workload virtual IP inventories.

import { isVcf91Plus, isImportWld, wldHasOwnNsxManager, wldNsxManagerExisting, wldInfraVlan } from './data.js?v=1.34.0';

// ── VIP ENGINE ──────────────────────────────────────────────────
let _vipId=0;
export function resetVipCounter(){_vipId=0;}
export function mkVIP(vipName,service,domain,vlan,notes){
  return {id:`vip-${++_vipId}`,vipName,associatedService:service,domain,vlan,notes,ipAddress:'',fqdn:''};
}

// Broadcom-documented VKS platform load balancer options (vSphere Supervisor / VKS networking):
// Foundation Load Balancer (FLB, VDS/basic L4), NSX Load Balancer (NSX-LB, L4, NSX Segment/VPC), Avi Load
// Balancer (Enterprise Edition, L4/L7 + WAF/GSLB, separate Avi license/deployment required).
export function vksLBLabel(lbType){
  return lbType==='avi'?'Avi Load Balancer':lbType==='foundation'?'Foundation Load Balancer':'NSX Load Balancer';
}

export function buildManagementVIPs(mgmt,project){
  resetVipCounter();
  const vips=[];
  const domain='Management Domain';
  const is91=isVcf91Plus(project.vcfVersion);
  const fleetDedicated=['dedicated-fleet-vlan','nsx-vlan-segment','nsx-overlay-segment'].includes(mgmt.fleetPlacement);
  const isOverlayModel=mgmt.fleetPlacement==='nsx-overlay-segment';
  // Mirrors core/vlan.js and core/appliances.js: Fleet VIP (9.0) / Log Management VIP (Day-0) always resolve to the
  // dedicated VLAN, never the overlay segment, regardless of fleetPlacement.
  const dedicatedVLANName=isOverlayModel?'VCF Management Dedicated VLAN':mgmt.fleetPlacement==='nsx-vlan-segment'?'Fleet NSX VLAN Segment':(is91?'VCF Management Services Runtime':'Fleet Network');
  const overlayVLANName='Fleet NSX Overlay Segment';
  const fleetVLAN=fleetDedicated?dedicatedVLANName:'Management VM Network';
  function platVLAN(req,name){if(req)return name;if(!fleetDedicated)return 'Management VM Network';return isOverlayModel?overlayVLANName:dedicatedVLANName;}

  vips.push(mkVIP('NSX Manager VIP','NSX Manager',domain,'Management VM Network',mgmt.nsxManagerMode==='clustered'?'Cluster VIP for NSX Manager 3-node cluster.':'Standalone NSX Manager — VIP reserved for future scale-out.'));
  // 9.1+: no Fleet VIP — only the 'Fleet components' FQDN, which already has its own IP on fleet-01 (Appliances tab).
  if(!is91) vips.push(mkVIP('Fleet VIP','Fleet',domain,fleetVLAN,mgmt.fleetMode==='clustered'?'Fleet HA cluster VIP.':'Fleet standalone VIP. Reserved for DNS stability.'));
  if(mgmt.aviDeployed) vips.push(mkVIP('AVI Controller Cluster VIP','Avi Load Balancer',domain,'Management VM Network','AVI Controller cluster VIP.'));
  // 9.1+: the VCF Operations load balancer FQDN is optional and HA-only (TechDocs 9.1) — no VIP in Simple mode.
  if(mgmt.vcfOperations.enabled&&!(is91&&mgmt.vcfOperations.mode!=='enterprise')){const v=platVLAN(mgmt.vcfOperations.requiresDedicatedVLAN,'VCF Operations Network');vips.push(mkVIP('VCF Operations VIP','VCF Operations',domain,v,is91?'Optional — external load balancer FQDN in front of the VCF Operations HA cluster.':mgmt.vcfOperations.mode==='enterprise'?'Enterprise analytics cluster VIP.':'Standalone VCF Operations VIP — reserved for DNS.'));}
  if(mgmt.vcfOperationsForLogs.enabled){
    if(is91){
      // 9.1: Log Management = 1 FQDN (LB endpoint), IPs (6 base + 1 or 2 per replica) allocated from the VCF Services Runtime block — no separate UI/ILB VIPs
      vips.push(mkVIP('VCF Log Management VIP','Log Management',domain,fleetVLAN,'Log Management endpoint (1 FQDN + 1 IP) — must be OUTSIDE the Services Runtime node pool. Its 6 node IPs (+1 per extra small/medium replica, +2 per large one) are taken from that pool.'));
    } else {
      const v=platVLAN(mgmt.vcfOperationsForLogs.requiresDedicatedVLAN,'VCF Operations for Logs Network');
      vips.push(mkVIP('VCF Operations for Logs UI VIP','VCF Operations for Logs',domain,v,mgmt.vcfOperationsForLogs.mode==='clustered'?'UI/API VIP for Logs cluster.':'Standalone Logs VIP — reserved for DNS.'));
      if(mgmt.vcfOperationsForLogs.mode==='clustered'&&mgmt.vcfOperationsForLogs.integratedLBVIP) vips.push(mkVIP('VCF Operations for Logs ILB Syslog VIP','VCF Operations for Logs — ILB',domain,v,'ILB VIP for syslog (UDP 514) and CFAPI. All log sources must point here.'));
    }
  }
  // 9.1+: no VCF Operations for Networks VIP in the TechDocs 9.1 FQDN/IP table (platform + collector IPs only).
  if(mgmt.vcfOperationsForNetworks.enabled&&!is91){const v=platVLAN(mgmt.vcfOperationsForNetworks.requiresDedicatedVLAN,'VCF Operations for Networks Network');vips.push(mkVIP('VCF Operations for Networks VIP','VCF Operations for Networks',domain,v,'VIP for VCF Ops for Networks UI/API.'));}
  if(mgmt.vcfAutomation.enabled){
    // Follows the same placement logic as VCF Operations / Ops for Networks / Identity Broker (platVLAN):
    // Management VM Network when fleetPlacement is Shared, the dedicated Fleet/Runtime VLAN when it's Dedicated
    // VLAN (Broadcom VCF-MGMT-DV-NET-REQD-001), or the NSX overlay segment in overlay mode (mirrors
    // core/appliances.js). requiresDedicatedVLAN still forces its own separate VLAN if explicitly set.
    const v=platVLAN(mgmt.vcfAutomation.requiresDedicatedVLAN,'VCF Automation Network');
    vips.push(mkVIP('VCF Automation VIP','VCF Automation',domain,v,is91?'VCF Automation 9.1 endpoint (FQDN = VIP). /29 block (5 IPs): 3 IPs assigned to nodes + 2 IPs buffer for redeploy/rolling updates.':(mgmt.vcfAutomation.mode==='clustered'?'Cluster VIP for VCF Automation HA (3 active + 1 upgrade node).':'Standalone VCF Automation VIP.')));
    if(mgmt.vcfAutomation.orchestratorMode==='standalone') vips.push(mkVIP('VCF Automation Orchestrator (vRO) VIP','VCF Automation Orchestrator (vRO)',domain,v,mgmt.vcfAutomation.orchestratorNodeCount>1?'Cluster VIP for standalone vRO HA cluster.':'Standalone vRO VIP — reserved for DNS.'));
  }
  // 9.1: Identity Broker has no separate VIP — its FQDN is the Services Runtime-integrated endpoint (1 FQDN + 1 IP from the Runtime block, see Appliances tab) ; 9.0 = appliance VIP
  if(mgmt.vcfIdentityBroker.enabled&&mgmt.vcfIdentityBroker.mode==='appliance'&&!is91){const v=mgmt.vcfIdentityBroker.requiresDedicatedVLAN?'VCF Identity Broker Network':'Management VM Network';vips.push(mkVIP('VCF Identity Broker VIP','VCF Identity Broker',domain,v,mgmt.vcfIdentityBroker.haEnabled?'HA VIP for Identity Broker cluster.':'Standalone Identity Broker VIP.'));}
  if(mgmt.vksEnabled||project.scenario==='vcf-automation-vks'){const lb=vksLBLabel(mgmt.vksLBType);vips.push(mkVIP('VKS Supervisor API VIP','VKS Supervisor',domain,'VKS Infrastructure','Kubernetes API server VIP.'));vips.push(mkVIP('VKS Ingress VIP Pool','VKS Load Balancer',domain,'VKS Infrastructure',`${lb} VIP pool for VKS workload ingress (Supervisor Service VPC public/private subnets).`));}
  mgmt.additionalServices.forEach(svc=>{if(svc.requiresVIP&&svc.vipCount>0){const v=svc.requiresDedicatedVLAN?`${svc.name} Network`:'Management VM Network';for(let i=1;i<=svc.vipCount;i++) vips.push(mkVIP(`${svc.name} VIP ${i}`,svc.name,domain,v,`Service VIP ${i} for ${svc.name}.`));}});
  return vips;
}

export function buildWorkloadVIPs(wld){
  const vips=[];
  const domain=wld.domainName;
  if(wldHasOwnNsxManager(wld)){
    const imp=isImportWld(wld), ex=wldNsxManagerExisting(wld);
    const v=mkVIP(`${domain} NSX Manager VIP`,'NSX Manager',domain,imp?wldInfraVlan(wld):'Management VM Network',ex?`Existing NSX Manager VIP of the imported vCenter.`:imp?`Appliance Cluster FQDN (VIP) of the NSX Manager deployed by the import of ${domain}.`:wld.nsxManagerMode==='clustered'?`NSX Manager cluster VIP for ${domain}.`:`NSX Manager VIP for ${domain} (reserved for DNS).`);
    if(ex) v.existing=true; vips.push(v);
  }
  if(isImportWld(wld)&&wld.nsxEnabled&&wld.importNsx==='shared'){
    // Reference only: the NSX Manager belongs to another domain, which already plans its IP. The import asks for this FQDN.
    const v=mkVIP(`${domain} NSX Manager VIP (shared)`,'NSX Manager',domain,wld.importSharedNsxFrom==='wld'?'':'Management VM Network',`Existing NSX Manager cluster joined by ${domain} (${wld.importSharedNsxFrom==='wld'?'another Workload Domain':'Management Domain'}): FQDN asked by the import, no IP to reserve.`);
    v.existing=true; v.reference=true; vips.push(v);
  }
  if(wld.aviEnabled) vips.push(mkVIP(`${domain} AVI VIP Pool`,'AVI Load Balancer',domain,'AVI VIP Network',`LB VIP pool for ${domain} workloads.`));
  if(wld.vksEnabled){const lb=vksLBLabel(wld.vksLBType);vips.push(mkVIP(`${domain} VKS Supervisor VIP`,'VKS Supervisor',domain,'VKS Infrastructure',`Kubernetes API VIP for ${domain}.`));vips.push(mkVIP(`${domain} VKS Ingress VIP Pool`,'VKS Ingress',domain,'VKS Infrastructure',`${lb} VIP pool for ${domain} VKS ingress (Supervisor Service VPC public/private subnets).`));}
  wld.additionalServices.forEach(svc=>{if(svc.requiresVIP&&svc.vipCount>0){const v=svc.requiresDedicatedVLAN?`${svc.name} Network`:'VM / Application Network';for(let i=1;i<=svc.vipCount;i++) vips.push(mkVIP(`${domain} ${svc.name} VIP ${i}`,svc.name,domain,v,`VIP for ${svc.name} in ${domain}.`));}});
  return vips;
}
