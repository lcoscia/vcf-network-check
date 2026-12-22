// Pure VLAN domain logic: builds management/workload VLAN lists and derives helper lookups.

import { recommendCIDR } from './sizing.js?v=1.34.0';
import { isVcf91Plus, isStretchedTopology, hasVsanWitness, effectiveHostCount, azNetworkMode, RECOMMENDED_MTU, isImportWld, wldHasOwnNsxManager, wldNsxManagerExisting, wldHasHostTep, wldInfraVlan, wldVcenterVlan, wldHasEdge, wldHasWitness, wldHasVpcExternal, isVlanBackedWld, vnaNodeCount, aviControllerCount, needsLicenseHub, importVmkPerHost, IMPORT_VC_VLAN } from './data.js?v=1.34.0';
import { ipToInt, intToIp } from './iprange.js?v=1.34.0';
import { buildMgmtServicesPlan } from './mgmtservices.js?v=1.34.0';

// ── VLAN ENGINE ─────────────────────────────────────────────────
let _vlanId=0;
export function resetVlanCounter(){_vlanId=0;}
export function makeVLAN(domain,vlanName,vlanType,description,purpose,mandatory,scope,requiredIPs,notes,bufferEnabled,bufferPercent){
  const rec=recommendCIDR(requiredIPs,bufferEnabled,bufferPercent);
  const az=/ — (AZ[12])$/.exec(vlanName)?.[1]||'';
  return {id:`vlan-${domain.toLowerCase().replace(/\s/g,'-')}-${++_vlanId}`,domain,vlanName,vlanType,description,purpose,mandatory,scope,requiredIPs,recommendedCIDR:rec.recommendedCIDR,minimumCIDR:rec.recommendedCIDR,notes,az,stretchedL2:false,recommendedMTU:RECOMMENDED_MTU[vlanType]||'',vlanId:'',cidr:'',gateway:'',rangeStart:'',rangeEnd:''};
}

// In a stretched domain, every VLAN row not tied to one AZ is used by hosts in both AZs, i.e. an L2 network stretched
// between them — except the vSAN Witness (third site) and the NSX overlay segment (not a physical VLAN).
function markStretched(vlans,isStretched){
  if(isStretched) vlans.forEach(v=>{v.stretchedL2=!v.az&&v.vlanType!=='vsan-witness'&&v.vlanType!=='overlay';});
  return vlans;
}

export function buildManagementVLANs(mgmt, project, workloadDomains=[], t=k=>k) {
  resetVlanCounter();
  const vlans=[];
  const buf=project.subnetBufferEnabled, bufPct=project.subnetBufferPercent;
  const domain='Management Domain';
  const is91=isVcf91Plus(project.vcfVersion);
  const fleetDedicated=['dedicated-fleet-vlan','nsx-vlan-segment','nsx-overlay-segment'].includes(mgmt.fleetPlacement);
  const isOverlayModel=mgmt.fleetPlacement==='nsx-overlay-segment';
  // Broadcom VCF 9.1 official network models: in the NSX Overlay Segment model (Model 3/4), Fleet/Instance/Services
  // Runtime/Identity Broker stay on the Day-0 dedicated VLAN — only Ops/Automation/Networks/License Server move to
  // the Day-2 overlay segment (see core/appliances.js, core/vips.js for the mirrored resolution).
  const dedicatedVLANName=isOverlayModel?'VCF Management Dedicated VLAN':mgmt.fleetPlacement==='nsx-vlan-segment'?'Fleet NSX VLAN Segment':(is91?'VCF Management Services Runtime':'Fleet Network');
  const overlayVLANName='Fleet NSX Overlay Segment';
  // Legacy name kept for the shared (non-split) VLAN row generated in dedicated-fleet-vlan / nsx-vlan-segment modes.
  const fleetVLANName=dedicatedVLANName;
  const fleetVLANType=mgmt.fleetPlacement==='nsx-vlan-segment'?'service':'fleet';
  const isStretched=isStretchedTopology(mgmt.topologyMode);
  const hostCount=effectiveHostCount(mgmt);
  // vMSC = "Stretch all Layer-2 Networks" (KB 417356): one VLAN/subnet per network, same VLAN ID on AZ1 and AZ2,
  // sized for AZ1+AZ2 hosts. Only vSAN stretched keeps separate AZ1/AZ2 rows.
  // Per-network AZ layout (core/data.js azNetworkMode): vSAN stretched follows the domain's azNetworks choice
  // (Broadcom default: per AZ), vMSC is always stretched. Always-stretched networks (VM Management, Edge, NFS…) use l2.
  const perAZ=key=>azNetworkMode(mgmt,key)==='per-az';
  const l2=isStretched?` — ${t('vlan.stretched_l2_note',{az1:mgmt.az1HostCount,az2:mgmt.az2HostCount})}`:'';
  const l2n=key=>azNetworkMode(mgmt,key)==='stretched'?l2:'';
  const azNote=` — ${t('vlan.per_az_note')}`;
  // Broadcom VCF 9.1 Services Runtime sizing: Minimum 12 IPs (/28) required for deployment; Recommended 30 IPs (/27)
  // reserved for new management components or scaling out existing ones (VCF 9.1 Planning and Preparation Workbook).
  // 9.1: the node pool is sized for the Day-0 minimum (12) + Log Management + Real-time Metrics, or 30 when reserved
  // (core/mgmtservices.js). Fleet / Instance / Services Runtime / Identity Broker / Log Management FQDNs each need
  // their own IP on the same network, OUTSIDE that pool — counted on top of it.
  const msPlan=buildMgmtServicesPlan(mgmt,project);
  const svcRuntimeBlockSize=msPlan?msPlan.pool.size:0;
  const fleetIPsBase=msPlan?(msPlan.endpoints.length+svcRuntimeBlockSize):2; // 9.0: Fleet appliance + Fleet VIP
  const msEndpointNames={fleet:'Fleet',instance:'Instance',runtime:'Services Runtime',idb:'Identity Broker','logs-vip':'Log Management'};
  const msEndpointsNote=msPlan?`${msPlan.endpoints.length} endpoint IPs outside the pool (${msPlan.endpoints.map(e=>msEndpointNames[e.key]).join(', ')})`:'';
  const msPoolNote=msPlan?`Services Runtime node pool: ${svcRuntimeBlockSize} IPs (${msPlan.pool.consumers.map(c=>c.key==='runtime'?'12 min':c.key==='logs'?`Log Mgmt ${c.ips}`:`Real-time Metrics ${c.ips}`).join(' + ')}${svcRuntimeBlockSize>msPlan.pool.required?`, reserved ${svcRuntimeBlockSize}`:''})`:'';

  if(perAZ('hostMgmt')){
    vlans.push(makeVLAN(domain,'ESXi Management — AZ1','management','ESXi vmk0 only','VMkernel vmk0 — Availability Zone 1','mandatory','dedicated',mgmt.az1HostCount,`${mgmt.az1HostCount} vmk0 IPs (AZ1)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'ESXi Management — AZ2','management','ESXi vmk0 only','VMkernel vmk0 — Availability Zone 2','mandatory','dedicated',mgmt.az2HostCount,`${mgmt.az2HostCount} vmk0 IPs (AZ2)${azNote}`,buf,bufPct));
  } else {
    vlans.push(makeVLAN(domain,'ESXi Management','management','ESXi vmk0 only','VMkernel vmk0 for out-of-band ESXi management','mandatory','dedicated',hostCount,`${hostCount} vmk0 IPs (1 per host)${l2n('hostMgmt')}`,buf,bufPct));
  }

  const nsxManagerCount=mgmt.nsxManagerMode==='clustered'?3:1;
  // C14: VIP NSX Manager réservée dans tous les modes (Simple + HA) pour permettre un futur scale-out HA sans ré-IP — confirmé par la table officielle des exigences IP/FQDN NSX Manager (Broadcom TechDocs VCF 9.1)
  const nsxVIPCount=1;
  const nsxEdgeMgmtIPs=mgmt.nsxEdgeDeployed?mgmt.nsxEdgeNodeCount:0;
  const fleetCountInMgmtVM=fleetDedicated?0:fleetIPsBase;
  const additionalSvcIPs=mgmt.additionalServices.filter(s=>!s.requiresDedicatedVLAN).reduce((a,s)=>a+s.applianceCount+(s.requiresVIP?s.vipCount:0),0);
  const aviControllerIPs=mgmt.aviDeployed?aviControllerCount(mgmt)+1:0;
  // Appliances of the Workload Domains and shared services that live on this network (core/appliances.js).
  const onMgmtVM=workloadDomains.filter(w=>wldInfraVlan(w)==='Management VM Network');
  const wldVcenterIPs=workloadDomains.filter(w=>wldVcenterVlan(w)==='Management VM Network').length;
  const hcxIPs=(mgmt.hcxEnabled?1:0)+onMgmtVM.filter(w=>w.hcxEnabled).length;
  const vnaIPs=vnaNodeCount(mgmt,project.vcfVersion)+workloadDomains.reduce((n,w)=>n+vnaNodeCount(w,project.vcfVersion),0);
  const sspInstallerIP=mgmt.sspEnabled?1:0;
  // License Hub 2.0 (9.1+): 1 management IP + 2 contiguous. 9.0: node pool 4 + service pool 4 + installer.
  const licenseHubIPs=needsLicenseHub(mgmt,workloadDomains)?(is91?3:9):0;
  const wldNSXManagerIPs=workloadDomains.reduce((sum,wld)=>{
    // Imported WLD: only when its vCenter (hence its NSX Manager, new or existing) runs on the Management Domain.
    if(!wldHasOwnNsxManager(wld)||wldInfraVlan(wld)!=='Management VM Network')return sum;
    return sum+(wld.nsxManagerMode==='clustered'?3:1)+1;
  },0);
  const opsCollectors=(!is91&&mgmt.vcfOperations.enabled)?mgmt.vcfOperations.remoteCollectorCount:0;
  const netsCollectors=mgmt.vcfOperationsForNetworks.enabled?mgmt.vcfOperationsForNetworks.collectorCount:0;
  const opsNodesInMgmtVM=(mgmt.vcfOperations.enabled&&!mgmt.vcfOperations.requiresDedicatedVLAN&&!fleetDedicated)?(mgmt.vcfOperations.mode==='enterprise'?3+1:1):0;
  // 9.1: Log Management node IPs come from the Services Runtime pool and its FQDN IP is one of the Management Services
  // endpoints — both already in fleetIPsBase (core/mgmtservices.js), so nothing here ; 9.0 = master+workers architecture
  const logsInMgmtVM=(mgmt.vcfOperationsForLogs.enabled&&!mgmt.vcfOperationsForLogs.requiresDedicatedVLAN&&!fleetDedicated)?(is91?0:(mgmt.vcfOperationsForLogs.mode==='clustered'?1+mgmt.vcfOperationsForLogs.workerCount+(mgmt.vcfOperationsForLogs.integratedLBVIP?2:1):1)):0;
  const netsNodesInMgmtVM=(mgmt.vcfOperationsForNetworks.enabled&&!mgmt.vcfOperationsForNetworks.requiresDedicatedVLAN&&!fleetDedicated)?mgmt.vcfOperationsForNetworks.platformNodeCount+(is91?0:1):0; // 9.0: + VIP
  // 9.1: VCF Automation Endpoint VIP (1 IP, vcf-automation-01) + dedicated VCF Services Runtime (1 IP) + /29 node
  // block (5 IPs: 3 node IPs + 2 buffer for redeploy/rolling updates) = 7 IPs total, per Broadcom's Network Design
  // Options page (VCF 9.1) — both appliances sit on aVLAN, so both must be counted here, consistent with how
  // opsNodesInMgmtVM/opsReqIPs above already include VCF Operations' own VIP. Counted here (Management VM Network)
  // ONLY when fleetPlacement is Shared — symmetric with opsNodesInMgmtVM/logsInMgmtVM/netsNodesInMgmtVM above; when
  // fleetDedicated it follows platVLAN like the others and is counted in the fleetDedicated block below instead ; 9.0 = VA nodes
  const autoInMgmtVM=(mgmt.vcfAutomation.enabled&&!mgmt.vcfAutomation.requiresDedicatedVLAN&&!fleetDedicated)?(is91?7:((mgmt.vcfAutomation.mode==='clustered'?4+1:1)+(mgmt.vcfAutomation.orchestratorMode==='standalone'?mgmt.vcfAutomation.orchestratorNodeCount+(mgmt.vcfAutomation.orchestratorNodeCount>1?1:0):0))):0;
  // 9.1: Identity Broker FQDN IP is one of the Management Services endpoints, already in fleetIPsBase ; 9.0 = VM appliances
  const ibInMgmtVM=(mgmt.vcfIdentityBroker.enabled&&mgmt.vcfIdentityBroker.mode==='appliance'&&!mgmt.vcfIdentityBroker.requiresDedicatedVLAN)?(is91?0:(mgmt.vcfIdentityBroker.haEnabled?3+1:1)):0;
  const cloudProxyIP=mgmt.vcfOperations.enabled&&mgmt.vcfOperations.cloudProxyEnabled?1:0;
  // Counted here (Management VM Network) only when fleetPlacement is Shared — symmetric with opsNodesInMgmtVM
  // above; when fleetDedicated the License Server follows VCF Operations' VLAN (appliances.js) and is counted in
  // the fleetDedicated block below instead, to avoid double-counting it in both places.
  const licServerIP=(mgmt.vcfOperations.enabled&&mgmt.vcfOperations.licenseServerEnabled&&!mgmt.vcfOperations.requiresDedicatedVLAN&&!fleetDedicated)?1:0;
  const mgmtVMIPs=1+1+nsxManagerCount+nsxVIPCount+nsxEdgeMgmtIPs+wldNSXManagerIPs+fleetCountInMgmtVM+additionalSvcIPs+aviControllerIPs+opsNodesInMgmtVM+opsCollectors+logsInMgmtVM+netsNodesInMgmtVM+netsCollectors+autoInMgmtVM+ibInMgmtVM+cloudProxyIP+licServerIP+wldVcenterIPs+hcxIPs+vnaIPs+sspInstallerIP+licenseHubIPs;
  const mgmtVMNotes=[
    'SDDC Manager, vCenter',
    `${nsxManagerCount} NSX Mgr + VIP`,
    nsxEdgeMgmtIPs?`${nsxEdgeMgmtIPs} Edge Mgmt`:'',
    !fleetDedicated?(is91?`${msEndpointsNote} + ${msPoolNote}`:'Fleet'):'',
    wldVcenterIPs?`${wldVcenterIPs} WLD vCenter`:'',
    wldNSXManagerIPs?`${wldNSXManagerIPs} WLD NSX Mgr + VIP`:'',
    additionalSvcIPs?`${additionalSvcIPs} additional services`:'',
    aviControllerIPs?'AVI Controllers':'',
    sspInstallerIP?'SSP Installer':'',
    licenseHubIPs?`${licenseHubIPs} License Hub`:'',
    vnaIPs?`${vnaIPs} VNA`:'',
    hcxIPs?`${hcxIPs} HCX Manager`:'',
    opsCollectors?`${opsCollectors} Ops Collectors`:'',
    netsCollectors?`${netsCollectors} Nets Collectors`:'',
    autoInMgmtVM&&is91?'7 IPs VCF Automation (1 Endpoint VIP + 1 dedicated Services Runtime + /29: 3 nodes + 2 buffer)':'',
    cloudProxyIP?'Cloud Proxy':'',
    licServerIP?'License Server':''
  ].filter(Boolean).join(' | ');
  vlans.push(makeVLAN(domain,'Management VM Network','vm-network','SDDC Manager, vCenter, NSX Managers, platform service VMs','All management plane VMs','mandatory','dedicated',mgmtVMIPs,mgmtVMNotes+l2,buf,bufPct));

  if(perAZ('vmotion')){
    vlans.push(makeVLAN(domain,'vMotion — AZ1','vmotion','VMkernel vMotion portgroup','Live migration — Availability Zone 1','mandatory','dedicated',mgmt.az1HostCount,`${mgmt.az1HostCount} vmk IPs (AZ1)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'vMotion — AZ2','vmotion','VMkernel vMotion portgroup','Live migration — Availability Zone 2','mandatory','dedicated',mgmt.az2HostCount,`${mgmt.az2HostCount} vmk IPs (AZ2)${azNote}`,buf,bufPct));
  } else {
    vlans.push(makeVLAN(domain,'vMotion','vmotion','VMkernel vMotion portgroup','Live migration','mandatory','dedicated',hostCount,`${hostCount} vmk IPs${l2n('vmotion')}`,buf,bufPct));
  }
  if(mgmt.storageType==='nfs'){
    vlans.push(makeVLAN(domain,'NFS Storage','nfs',t('vlan.nfs_vmk_desc'),'NFS primary storage — 1 vmk per host. L2 mandatory between ESXi and NFS server.','mandatory','dedicated',hostCount,t('vlan.nfs_notes_mgmt',{n:hostCount})+l2,buf,bufPct));
  } else if(mgmt.storageType==='vmfs'){
    // VMFS sur SAN (iSCSI/FC) : pas de VLAN VMkernel de stockage généré automatiquement
    // L'iSCSI doit être configuré manuellement via "Additional Services" si un VLAN dédié est requis
  } else if(perAZ('vsan')){
    // vSAN ESA/OSA en Stretched Cluster : L2 ou L3 entre AZ1/AZ2, mais L3 obligatoire vers le Witness (modélisé séparément ci-dessous)
    vlans.push(makeVLAN(domain,'vSAN — AZ1','vsan','vSAN ESA VMkernel','vSAN ESA storage — Availability Zone 1 (L2 or L3 to AZ2, L3-only to Witness)','mandatory','dedicated',mgmt.az1HostCount,`${mgmt.az1HostCount} vmk IPs (AZ1, vSAN ESA)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'vSAN — AZ2','vsan','vSAN ESA VMkernel','vSAN ESA storage — Availability Zone 2 (L2 or L3 to AZ1, L3-only to Witness)','mandatory','dedicated',mgmt.az2HostCount,`${mgmt.az2HostCount} vmk IPs (AZ2, vSAN ESA)${azNote}`,buf,bufPct));
  } else {
    // vSAN ESA (default) ou vSAN OSA
    vlans.push(makeVLAN(domain,'vSAN','vsan','vSAN ESA VMkernel','vSAN ESA storage — 1 vmk per host','mandatory','dedicated',hostCount,`${hostCount} vmk IPs (vSAN ESA)${l2n('vsan')}`,buf,bufPct));
  }
  if(perAZ('hostTep')){
    const tepAZ1=mgmt.az1HostCount*mgmt.tepInterfacesPerHost, tepAZ2=mgmt.az2HostCount*mgmt.tepInterfacesPerHost;
    vlans.push(makeVLAN(domain,'NSX Host TEP — AZ1','nsx-tep','NSX Host TEP pool','Geneve overlay for ESXi hosts — Availability Zone 1','mandatory','dedicated',tepAZ1,`${mgmt.az1HostCount} hosts × ${mgmt.tepInterfacesPerHost} = ${tepAZ1} IPs (AZ1)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'NSX Host TEP — AZ2','nsx-tep','NSX Host TEP pool','Geneve overlay for ESXi hosts — Availability Zone 2','mandatory','dedicated',tepAZ2,`${mgmt.az2HostCount} hosts × ${mgmt.tepInterfacesPerHost} = ${tepAZ2} IPs (AZ2)${azNote}`,buf,bufPct));
  } else {
    const tepIPs=hostCount*mgmt.tepInterfacesPerHost;
    vlans.push(makeVLAN(domain,'NSX Host TEP','nsx-tep','NSX Host TEP pool','Geneve overlay for ESXi hosts','mandatory','dedicated',tepIPs,`${hostCount} hosts × ${mgmt.tepInterfacesPerHost} = ${tepIPs} IPs${l2n('hostTep')}`,buf,bufPct));
  }
  // vSAN Witness only exists for a vSAN stretched cluster — a vMSC (non-vSAN FC/NFS/iSCSI) uses the array
  // vendor's tiebreaker, not a vSAN Witness Host (KB 417356). Mirrors core/appliances.js.
  if(hasVsanWitness(mgmt.topologyMode)){
    const witnessIPs=mgmt.witnessDedicatedVsanVmk?2:1;
    const witnessNotes=mgmt.witnessDedicatedVsanVmk
      ?'2 IPs: vmk0 (management) + vmk1 (dedicated vSAN witness traffic)'
      :'1 IP: vmk0 shared for management + witness traffic (Broadcom default)';
    vlans.push(makeVLAN(domain,'vSAN Witness Traffic — Witness Appliance','vsan-witness','vSAN Witness Host VMkernel (not part of AZ1/AZ2)','Quorum/Witness component — requires independent L3 routing to both AZ1 and AZ2 (not a scalable 3rd site)','mandatory','dedicated',witnessIPs,witnessNotes,buf,bufPct));
  }

  // 9.1+ VPC Gateway Connectivity (P&P workbook, Deploy Management Domain — its pre-filled value is Centralized, so
  // that is the default here): "Distributed connectivity" needs an
  // external VLAN + gateway for the Distributed Transit Gateway at bring-up; "Centralized" is configured after
  // bring-up on NSX Edges (Edge uplink VLANs below) and adds no VLAN here.
  if(is91&&mgmt.vpcConnectivity==='distributed'){
    const n=Math.max(1,Math.floor(Number(mgmt.vpcExternalIPs)||0));
    vlans.push(makeVLAN(domain,'VPC External (Distributed Transit Gateway)','vpc-external','External network for the NSX Distributed Transit Gateway','VPC Gateway Connectivity — Distributed','scenario-driven','dedicated',n,`${n} IPs planned for the VPC external IP block (public subnets / NAT) — adjust in Management Domain → NSX${l2}`,buf,bufPct));
  }

  if(mgmt.nsxEdgeDeployed){
    vlans.push(makeVLAN(domain,'NSX Edge TEP','nsx-tep','NSX Edge TEP — separate from Host TEP','Dedicated TEP for Edge nodes','mandatory','dedicated',mgmt.nsxEdgeNodeCount,`${mgmt.nsxEdgeNodeCount} Edge TEP IPs${l2}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'NSX Edge Uplink 1','nsx-edge-uplink1','Edge uplink 1 (North-South)','Physical underlay uplink','mandatory','dedicated',mgmt.nsxEdgeNodeCount,`${mgmt.nsxEdgeNodeCount} IPs${l2}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'NSX Edge Uplink 2','nsx-edge-uplink2','Edge uplink 2 (redundant)','Redundant underlay uplink','mandatory','dedicated',mgmt.nsxEdgeNodeCount,`${mgmt.nsxEdgeNodeCount} IPs${l2}`,buf,bufPct));
  }

  if(fleetDedicated){
    let fleetIPs=fleetIPsBase;
    const fleetNotes=is91?[msEndpointsNote,msPoolNote]:['1 Fleet appliance + VIP'];
    // Broadcom VCF 9.1 official Dedicated VLAN + NSX Overlay Segment model: VCF Operations / VCF Automation (9.0) /
    // VCF Operations for Networks are Day-2 components that move to the overlay segment — Fleet/Instance/Services
    // Runtime/Identity Broker (above) stay on the Day-0 dedicated VLAN. For the other 3 placement modes (no overlay
    // layer), everything below is aggregated onto the single shared VLAN row exactly as before.
    let overlayIPs=0;
    const overlayNotes=[];
    if(mgmt.vcfOperations.enabled&&!mgmt.vcfOperations.requiresDedicatedVLAN){
      // License Server (if enabled) is deployed alongside VCF Operations and always follows its VLAN
      // (appliances.js: mkApp('vcf-license-server-01',...,opsVLAN,...) — opsVLAN=platVLAN(...)). Verified against
      // appliances.js before deciding: in the overlay model opsVLAN resolves to the overlay segment too, so the
      // License Server IP was ALSO missing from overlayIPs before this fix (same double-counting bug, not just the
      // non-overlay branch) — both branches below are corrected together, not just the fleetIPs one.
      const licN=mgmt.vcfOperations.licenseServerEnabled?1:0;
      const n=(mgmt.vcfOperations.mode==='enterprise'?4:1)+licN;
      if(isOverlayModel){overlayIPs+=n;overlayNotes.push(`VCF Ops: ${n} IPs`+(licN?' (incl. License Server)':''));} else {fleetIPs+=n;fleetNotes.push(`VCF Ops: ${n} IPs`+(licN?' (incl. License Server)':''));}
    }
    // 9.1: Log Management (6 base IPs + 1 or 2/replica, Day-N) is allocated from the Services Runtime block itself — it
    // stays with Fleet/Instance/Runtime (dedicated VLAN) even in overlay mode, it does not move to the overlay
    // segment ; 9.0 = master+workers architecture, counted like the other platform services below.
    if(mgmt.vcfOperationsForLogs.enabled&&!mgmt.vcfOperationsForLogs.requiresDedicatedVLAN){
      if(!is91){
        const n=mgmt.vcfOperationsForLogs.mode==='clustered'?1+mgmt.vcfOperationsForLogs.workerCount+(mgmt.vcfOperationsForLogs.integratedLBVIP?2:1):1;
        if(isOverlayModel){overlayIPs+=n;overlayNotes.push(`VCF Logs: ${n} IPs`);} else {fleetIPs+=n;fleetNotes.push(`VCF Logs: ${n} IPs`);}
      }
    }
    if(mgmt.vcfOperationsForNetworks.enabled&&!mgmt.vcfOperationsForNetworks.requiresDedicatedVLAN){
      const n=mgmt.vcfOperationsForNetworks.platformNodeCount+(is91?0:1); // 9.0: + VIP
      if(isOverlayModel){overlayIPs+=n;overlayNotes.push(`VCF Nets: ${n} IPs`);} else {fleetIPs+=n;fleetNotes.push(`VCF Nets: ${n} IPs`);}
    }
    // VCF Automation follows the same dedicated-VLAN/overlay placement as VCF Operations/Ops for Networks above
    // (Broadcom VCF-MGMT-DV-NET-REQD-001 — Automation joins the same dedicated VLAN as Fleet/Instance/Runtime,
    // Day-0, no API step). 9.1: 7 IPs (1 Endpoint VIP + 1 dedicated Services Runtime + /29 node block: 3 nodes + 2
    // buffer) + standalone vRO nodes if applicable — same formula as autoReqIPs below (VCF Automation Network dedicated
    // VLAN row), kept in sync deliberately, do not let them drift. 9.0 = VA nodes counted here (unchanged).
    if(mgmt.vcfAutomation.enabled&&!mgmt.vcfAutomation.requiresDedicatedVLAN){
      const n=is91
        ?7+(mgmt.vcfAutomation.orchestratorMode==='standalone'?mgmt.vcfAutomation.orchestratorNodeCount+(mgmt.vcfAutomation.orchestratorNodeCount>1?1:0):0)
        :(mgmt.vcfAutomation.mode==='clustered'?5:1)+(mgmt.vcfAutomation.orchestratorMode==='standalone'?mgmt.vcfAutomation.orchestratorNodeCount+(mgmt.vcfAutomation.orchestratorNodeCount>1?1:0):0);
      if(isOverlayModel){overlayIPs+=n;overlayNotes.push(`VCF Auto: ${n} IPs`);} else {fleetIPs+=n;fleetNotes.push(`VCF Auto: ${n} IPs`);}
    }
    fleetNotes.push('Collectors always in Mgmt VM Network');
    if(isOverlayModel){
      overlayNotes.push('Collectors always in Mgmt VM Network');
      // Dedicated VLAN (Models 3/4): one Day-0 physical VLAN — in a stretched domain it is a single L2 network
      // stretched between AZ1/AZ2 (Broadcom: "VCF management network must be stretched"), never duplicated per AZ.
      vlans.push(makeVLAN(domain,dedicatedVLANName,'fleet',`${dedicatedVLANName} — Fleet appliance + Instance + Services Runtime (Day-0)`,t('vlan.fleet_platform_purpose',{placement:mgmt.fleetPlacement}),'scenario-driven','dedicated',fleetIPs,fleetNotes.join(' | ')+l2,buf,bufPct));
      // The overlay segment itself is never duplicated AZ1/AZ2 — it is a single NSX Federation-stretched segment.
      const overlayNote2=t('vlan.fleet_note_overlay')+(isStretched?` — ${t('vlan.overlay_federation_note')}`:'');
      vlans.push(makeVLAN(domain,overlayVLANName,'overlay',`${overlayVLANName} — VCF Operations/Automation/Networks (Day-2)`,t('vlan.fleet_platform_purpose',{placement:mgmt.fleetPlacement}),'scenario-driven','dedicated',overlayIPs,overlayNotes.join(' | ')+overlayNote2,buf,bufPct));
    } else {
      const fleetNote2=mgmt.fleetPlacement==='nsx-vlan-segment'?t('vlan.fleet_note_vlan'):'';
      vlans.push(makeVLAN(domain,fleetVLANName,fleetVLANType,`${fleetVLANName} — Fleet appliance + platform service nodes`,t('vlan.fleet_platform_purpose',{placement:mgmt.fleetPlacement}),'scenario-driven','dedicated',fleetIPs,fleetNotes.join(' | ')+fleetNote2,buf,bufPct));
    }
  }

  if(mgmt.aviDeployed)vlans.push(makeVLAN(domain,'AVI Management','avi','AVI SE management','AVI load balancer management','scenario-driven','dedicated',4,'AVI SE management IPs',buf,bufPct));
  if(mgmt.vksEnabled||project.scenario==='vcf-automation-vks')vlans.push(makeVLAN(domain,'VKS Infrastructure','vks','VKS Supervisor — 5 IPs (recommended as a contiguous block)','Kubernetes Supervisor control plane','scenario-driven','dedicated',5,'5 IPs (recommended contiguous block): 3 control plane VMs + 1 floating + 1 patching. Note: workload network, AVI VIP pool, ingress/egress CIDR and pod CIDR are separate additional requirements.',buf,bufPct));

  // 9.1: VCF Automation gets its own dedicated VLAN row only when requiresDedicatedVLAN is explicitly checked —
  // name MUST stay identical to the 'VCF Automation Network' string already used in core/appliances.js /
  // core/vips.js, otherwise the appliance/VIP → VLAN join breaks silently. Default (unchecked) keeps VCF Automation
  // following platVLAN like VCF Operations/Ops for Networks/Identity Broker (Management VM Network in Shared mode,
  // the dedicated Fleet/Runtime VLAN in Dedicated VLAN mode — see autoInMgmtVM / the fleetDedicated block above).
  // IMPORTANT — this requiresDedicatedVLAN flag is NOT reachable from any UI checkbox under dedicated-fleet-vlan
  // or shared-mgmt-vlan: Broadcom (VCF-MGMT-DV-NET-REQD-001) documents exactly ONE dedicated VLAN under those
  // models, shared by Fleet/Instance/Runtime/Operations/Operations for Networks/Automation/License Server — no
  // per-component separate-VLAN option. (The NSX Overlay Segment model is different: there the Day-0/Day-2 split
  // is structural and real — see isOverlayModel above.) Do not add a UI checkbox for this without a new Broadcom
  // documentation citation — this exact mistake was made for VCF Automation in v1.18.0 and is fixed by this patch.
  if(is91&&mgmt.vcfAutomation.enabled&&mgmt.vcfAutomation.requiresDedicatedVLAN){
    const auto=mgmt.vcfAutomation;
    const autoReqIPs=7+(auto.orchestratorMode==='standalone'?auto.orchestratorNodeCount+(auto.orchestratorNodeCount>1?1:0):0);
    vlans.push(makeVLAN(domain,'VCF Automation Network','service','Dedicated network for VCF Automation','VCF Automation Endpoint VIP + dedicated Services Runtime + /29 node block (+ standalone vRO nodes if applicable)','scenario-driven','dedicated',autoReqIPs,'7 IPs VCF Automation (1 Endpoint VIP + 1 dedicated Services Runtime + /29: 3 nodes + 2 buffer)'+(auto.orchestratorMode==='standalone'?` + ${auto.orchestratorNodeCount} vRO node(s)`:''),buf,bufPct));
  }

  // Same gap as VCF Automation above, now closed for the other 5 services whose appliances.js/vips.js already
  // compute a dedicated VLAN name (VCF Operations, Ops for Logs [9.0 and 9.1], Ops for Networks, Identity
  // Broker, SSP) but which core/vlan.js never turned into an actual VLAN row. Names below MUST stay byte-for-byte
  // identical to the strings used in core/appliances.js / core/vips.js — verified by grep, not by inspection alone.
  // IMPORTANT — same caveat as the VCF Automation block above: none of these requiresDedicatedVLAN blocks (VCF
  // Operations Network / Log Management Network / VCF Operations for Logs Network / VCF Operations for Networks
  // Network / VCF Identity Broker Network) are reachable from any UI checkbox under dedicated-fleet-vlan or
  // shared-mgmt-vlan — that's intentional. Broadcom (VCF-MGMT-DV-NET-REQD-001) documents a single shared dedicated
  // VLAN under those models, not a per-component option; only the NSX Overlay Segment model has a real, structural
  // Day-0/Day-2 split (isOverlayModel). Do not wire a UI checkbox to any of these without a fresh Broadcom
  // documentation citation — see the VCF Automation v1.18.0 mistake this patch corrects.
  if(mgmt.vcfOperations.enabled&&mgmt.vcfOperations.requiresDedicatedVLAN){
    const ops=mgmt.vcfOperations;
    const nc=ops.mode==='enterprise'?3:1;
    const licIP=ops.licenseServerEnabled?1:0;
    // nc nodes (appliances.js) + License Server appliance, if enabled, follows the same VLAN (appliances.js) + 1
    // VIP (vips.js generates 'VCF Operations VIP' unconditionally whenever VCF Operations is enabled).
    // 9.1+: the VCF Operations load balancer FQDN is optional and HA-only (TechDocs 9.1) — no VIP in Simple mode.
    const opsVIP=(is91&&ops.mode!=='enterprise')?0:1;
    const opsReqIPs=nc+licIP+opsVIP;
    vlans.push(makeVLAN(domain,'VCF Operations Network','service','Dedicated network for VCF Operations','VCF Operations node(s) + License Server (if enabled) + VIP','scenario-driven','dedicated',opsReqIPs,`${nc} node(s)${licIP?' + License Server':''}${opsVIP?' + 1 VIP':''}`,buf,bufPct));
  }
  if(mgmt.vcfOperationsForLogs.enabled&&mgmt.vcfOperationsForLogs.requiresDedicatedVLAN){
    const logs=mgmt.vcfOperationsForLogs;
    if(is91){
      // 9.1+: no row. Log Management is a VCF services runtime service (no appliance) — its FQDN IP is counted with
      // the Management Services endpoints and its node IPs in the runtime pool (core/mgmtservices.js).
    } else {
      // 9.0: master + workers (if clustered) + UI VIP (unconditional) + ILB VIP (if clustered & integratedLBVIP).
      const logsReqIPs=1+(logs.mode==='clustered'?logs.workerCount:0)+1+(logs.mode==='clustered'&&logs.integratedLBVIP?1:0);
      vlans.push(makeVLAN(domain,'VCF Operations for Logs Network','service','Dedicated network for VCF Operations for Logs (9.0)','Master + workers (if clustered) + UI VIP + ILB VIP (if applicable)','scenario-driven','dedicated',logsReqIPs,`1 master${logs.mode==='clustered'?` + ${logs.workerCount} worker(s)`:''} + 1 UI VIP${logs.mode==='clustered'&&logs.integratedLBVIP?' + 1 ILB VIP':''}`,buf,bufPct));
    }
  }
  if(mgmt.vcfOperationsForNetworks.enabled&&mgmt.vcfOperationsForNetworks.requiresDedicatedVLAN){
    const nets=mgmt.vcfOperationsForNetworks;
    // platformNodeCount platform VMs (collectors always stay on Management VM Network, appliances.js) + 1 VIP
    // (vips.js generates 'VCF Operations for Networks VIP' in 9.0 only).
    // 9.1+: no VCF Operations for Networks VIP in the TechDocs 9.1 FQDN/IP table (platform + collector IPs only).
    const netsReqIPs=nets.platformNodeCount+(is91?0:1);
    vlans.push(makeVLAN(domain,'VCF Operations for Networks Network','service','Dedicated network for VCF Operations for Networks','Platform VM(s) + VIP (collectors stay on Management VM Network)','scenario-driven','dedicated',netsReqIPs,`${nets.platformNodeCount} platform VM(s) + 1 VIP`,buf,bufPct));
  }
  if(mgmt.vcfIdentityBroker.enabled&&mgmt.vcfIdentityBroker.mode==='appliance'&&mgmt.vcfIdentityBroker.requiresDedicatedVLAN){
    const ib=mgmt.vcfIdentityBroker;
    // 9.1: single Services-Runtime-integrated appliance, no separate VIP (vips.js: !is91 guard). 9.0: HA-dependent
    // appliance count (1 or 3) + 1 VIP (vips.js generates 'VCF Identity Broker VIP' unconditionally for 9.0 when
    // mode==='appliance').
    const ibReqIPs=is91?1:((ib.haEnabled?3:1)+1);
    vlans.push(makeVLAN(domain,'VCF Identity Broker Network','service','Dedicated network for VCF Identity Broker',is91?'Identity Broker (Services Runtime-integrated, no separate VIP in 9.1)':'Identity Broker appliance(s) + VIP','scenario-driven','dedicated',ibReqIPs,is91?'1 IP: Identity Broker (no dedicated VIP in 9.1)':`${ib.haEnabled?3:1} appliance(s) + 1 VIP`,buf,bufPct));
  }
  if(mgmt.sspEnabled){
    // SSP has no separate "dedicated VLAN" toggle — appliances.js always routes the SSP Node Pool (9 IPs: 3
    // controllers + minimum 4 workers) and SSP Service IP Pool (5 IPs: Instance + Messaging) to 'SSP Network'
    // whenever sspEnabled is true. No dedicated SSP VIP is generated by vips.js (grep-confirmed) — the two pool
    // rows above already account for every IP consumed here. (The SSPI installer is separate, on Management VM
    // Network — see appliances.js — so this VLAN's 14 IPs excludes it; reference.js's per-unit total of 15
    // includes the SSPI.)
    vlans.push(makeVLAN(domain,'SSP Network','service','Dedicated network for Security Services Platform (SSP)','SSP Node Pool + SSP Service IP Pool','scenario-driven','dedicated',14,'9 IPs Node Pool (3 controllers + min. 4 workers) + 5 IPs Service Pool (Instance + Messaging)',buf,bufPct));
  }

  mgmt.additionalServices.filter(s=>s.requiresDedicatedVLAN).forEach(svc=>vlans.push(makeVLAN(domain,`${svc.name} Network`,'service',`Dedicated network for ${svc.name}`,`Service VLAN: ${svc.name}`,'optional','dedicated',svc.applianceCount+(svc.requiresVIP?svc.vipCount:0),svc.notes||`${svc.applianceCount} appliances`,buf,bufPct)));
  return markStretched(vlans,isStretched);
}

export function buildWorkloadVLANs(wld, project, t=k=>k) {
  resetVlanCounter();
  const vlans=[];
  const buf=project.subnetBufferEnabled,bufPct=project.subnetBufferPercent;
  const domain=wld.domainName;
  const scope=wld.dedicatedVLANs?'dedicated':'shared';
  const isStretched=isStretchedTopology(wld.topologyMode);
  const hostCount=effectiveHostCount(wld);
  // Same "Stretch all Layer-2 Networks" rule as buildManagementVLANs for a vMSC Workload Domain.
  // Per-network AZ layout (core/data.js azNetworkMode): vSAN stretched follows the domain's azNetworks choice
  // (Broadcom default: per AZ), vMSC is always stretched. Always-stretched networks (VM Management, Edge, NFS…) use l2.
  const perAZ=key=>azNetworkMode(wld,key)==='per-az';
  const l2=isStretched?` — ${t('vlan.stretched_l2_note',{az1:wld.az1HostCount,az2:wld.az2HostCount})}`:'';
  const l2n=key=>azNetworkMode(wld,key)==='stretched'?l2:'';
  const azNote=` — ${t('vlan.per_az_note')}`;
  // Imported hosts can have several management / vMotion VMkernels (9.1.2+): one IP each.
  const mgmtVmk=importVmkPerHost(wld,'importMgmtVmkPerHost'), vmoVmk=importVmkPerHost(wld,'importVmotionVmkPerHost');
  const vmkNote=(n,k,vmk)=>k>1?`${n} hosts × ${k} VMkernels = ${n*k} IPs`:`${n} ${vmk} IPs`;

  if(perAZ('hostMgmt')){
    vlans.push(makeVLAN(domain,'ESXi Management — AZ1','management','vmk0 only','ESXi vmk0 — Availability Zone 1','mandatory',scope,wld.az1HostCount*mgmtVmk,`${vmkNote(wld.az1HostCount,mgmtVmk,'vmk0')} (AZ1)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'ESXi Management — AZ2','management','vmk0 only','ESXi vmk0 — Availability Zone 2','mandatory',scope,wld.az2HostCount*mgmtVmk,`${vmkNote(wld.az2HostCount,mgmtVmk,'vmk0')} (AZ2)${azNote}`,buf,bufPct));
  } else {
    vlans.push(makeVLAN(domain,'ESXi Management','management','vmk0 only','ESXi vmk0 for workload domain hosts','mandatory',scope,hostCount*mgmtVmk,`${vmkNote(hostCount,mgmtVmk,'vmk0')}${l2n('hostMgmt')}`,buf,bufPct));
  }
  vlans.push(makeVLAN(domain,'VM / Application Network','vm-network','Workload VM network','Application VLAN','mandatory',scope,32,'Adjust to actual VM count'+l2,buf,bufPct));
  if(perAZ('vmotion')){
    vlans.push(makeVLAN(domain,'vMotion — AZ1','vmotion','VMkernel vMotion','Live migration — Availability Zone 1','mandatory',scope,wld.az1HostCount*vmoVmk,`${vmkNote(wld.az1HostCount,vmoVmk,'vmk')} (AZ1)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'vMotion — AZ2','vmotion','VMkernel vMotion','Live migration — Availability Zone 2','mandatory',scope,wld.az2HostCount*vmoVmk,`${vmkNote(wld.az2HostCount,vmoVmk,'vmk')} (AZ2)${azNote}`,buf,bufPct));
  } else {
    vlans.push(makeVLAN(domain,'vMotion','vmotion','VMkernel vMotion','Live migration','mandatory',scope,hostCount*vmoVmk,`${vmkNote(hostCount,vmoVmk,'vmk')}${l2n('vmotion')}`,buf,bufPct));
  }
  if(wld.storageType==='nfs'){
    vlans.push(makeVLAN(domain,'NFS Storage','nfs',t('vlan.nfs_vmk_desc'),'NFS primary storage — 1 vmk per host. L2 mandatory.','mandatory',scope,hostCount,t('vlan.nfs_notes_wld',{n:hostCount})+l2,buf,bufPct));
  } else if(wld.storageType==='vmfs'){
    // VMFS sur SAN : pas de VLAN VMkernel de stockage généré
  } else if(perAZ('vsan')){
    vlans.push(makeVLAN(domain,'vSAN — AZ1','vsan','vSAN ESA VMkernel','vSAN storage — Availability Zone 1 (L2 or L3 to AZ2, L3-only to Witness)','mandatory',scope,wld.az1HostCount,`${wld.az1HostCount} vmk IPs (AZ1, vSAN ESA)${azNote}`,buf,bufPct));
    vlans.push(makeVLAN(domain,'vSAN — AZ2','vsan','vSAN ESA VMkernel','vSAN storage — Availability Zone 2 (L2 or L3 to AZ1, L3-only to Witness)','mandatory',scope,wld.az2HostCount,`${wld.az2HostCount} vmk IPs (AZ2, vSAN ESA)${azNote}`,buf,bufPct));
  } else {
    vlans.push(makeVLAN(domain,'vSAN','vsan','vSAN ESA VMkernel','vSAN storage — 1 vmk per host','mandatory',scope,hostCount,`${hostCount} vmk IPs (vSAN ESA)${l2n('vsan')}`,buf,bufPct));
  }

  if(wld.nsxEnabled){
    if(!wldHasHostTep(wld)){
      // No Host TEP VMkernel: VLAN-backed VPC (9.1.1+), or import without dedicated TEPs (VLAN / overlay on vmk0)
    } else if(perAZ('hostTep')){
      const tepAZ1=wld.az1HostCount*wld.tepInterfacesPerHost, tepAZ2=wld.az2HostCount*wld.tepInterfacesPerHost;
      vlans.push(makeVLAN(domain,'NSX Host TEP — AZ1','nsx-tep','NSX Host TEP pool','Geneve overlay — Availability Zone 1','mandatory',scope,tepAZ1,`${wld.az1HostCount} × ${wld.tepInterfacesPerHost} = ${tepAZ1} IPs (AZ1)${azNote}`,buf,bufPct));
      vlans.push(makeVLAN(domain,'NSX Host TEP — AZ2','nsx-tep','NSX Host TEP pool','Geneve overlay — Availability Zone 2','mandatory',scope,tepAZ2,`${wld.az2HostCount} × ${wld.tepInterfacesPerHost} = ${tepAZ2} IPs (AZ2)${azNote}`,buf,bufPct));
    } else {
      const tepIPs=hostCount*wld.tepInterfacesPerHost;
      vlans.push(makeVLAN(domain,'NSX Host TEP','nsx-tep','NSX Host TEP pool','Geneve overlay','mandatory',scope,tepIPs,`${hostCount} × ${wld.tepInterfacesPerHost} = ${tepIPs} IPs${l2n('hostTep')}`,buf,bufPct));
    }
    if(wldHasEdge(wld)){
      const edgeScope=wld.sharedEdgeUplinks?'shared':'dedicated';
      vlans.push(makeVLAN(domain,'NSX Edge TEP','nsx-tep','Edge TEP — separate from Host TEP','Dedicated TEP for Edge','mandatory',scope,wld.edgeNodeCount,`${wld.edgeNodeCount} Edge TEP IPs${l2}`,buf,bufPct));
      vlans.push(makeVLAN(domain,'NSX Edge Uplink 1','nsx-edge-uplink1','Edge uplink 1','N-S uplink','mandatory',edgeScope,wld.edgeNodeCount,`${wld.edgeNodeCount} IPs${l2}`,buf,bufPct));
      vlans.push(makeVLAN(domain,'NSX Edge Uplink 2','nsx-edge-uplink2','Edge uplink 2','Redundant uplink','mandatory',edgeScope,wld.edgeNodeCount,`${wld.edgeNodeCount} IPs${l2}`,buf,bufPct));
    }
  }
  if(wldHasVpcExternal(wld,project.vcfVersion)){
    const n=Math.max(1,Math.floor(Number(wld.vpcExternalIPs)||0));
    vlans.push(makeVLAN(domain,'VPC External (Distributed Transit Gateway)','vpc-external','External network for the NSX Distributed Transit Gateway',isVlanBackedWld(wld)?'VLAN-backed VPC — external VLAN + gateway, extended to every host':'VPC Gateway Connectivity — Distributed','mandatory','dedicated',n,`${n} IPs planned for the VPC external IP block (public subnets / NAT; the gateway is excluded)${l2}`,buf,bufPct));
  }
  if(wldHasWitness(wld)){
    const witnessIPs=wld.witnessDedicatedVsanVmk?2:1;
    const witnessNotes=wld.witnessDedicatedVsanVmk
      ?'2 IPs: vmk0 (management) + vmk1 (dedicated vSAN witness traffic)'
      :'1 IP: vmk0 shared for management + witness traffic (Broadcom default)';
    vlans.push(makeVLAN(domain,'vSAN Witness Traffic — Witness Appliance','vsan-witness','vSAN Witness Host VMkernel (not part of AZ1/AZ2)','Quorum/Witness component — requires independent L3 routing to both AZ1 and AZ2 (not a scalable 3rd site)','mandatory','dedicated',witnessIPs,witnessNotes,buf,bufPct));
  }
  if(wld.aviEnabled)vlans.push(makeVLAN(domain,'AVI VIP Network','avi','AVI VIP pool','VIP pool for AVI load balancer services','scenario-driven','dedicated',32,'Adjust to service count',buf,bufPct));
  if(wld.vksEnabled)vlans.push(makeVLAN(domain,'VKS Infrastructure','vks','VKS Supervisor — 5 IPs (recommended as a contiguous block)','Kubernetes Supervisor','scenario-driven','dedicated',5,'5 IPs (recommended contiguous block): 3 control plane + 1 floating + 1 patching. Note: workload network, AVI VIP pool, ingress/egress CIDR and pod CIDR are separate additional requirements.',buf,bufPct));
  if(wld.sspEnabled&&wldHasOwnNsxManager(wld)){
    // Mirrors appliances.js buildWorkloadAppliances: SSP Node Pool (9 IPs) + SSP Service IP Pool (5 IPs) on
    // 'SSP Network', gated on nsxEnabled && nsxManagerMode!=='shared'. No dedicated SSP VIP in vips.js.
    vlans.push(makeVLAN(domain,'SSP Network','service','Dedicated network for Security Services Platform (SSP)','SSP Node Pool + SSP Service IP Pool','scenario-driven','dedicated',14,'9 IPs Node Pool (3 controllers + min. 4 workers) + 5 IPs Service Pool (Instance + Messaging)',buf,bufPct));
  }
  wld.additionalServices.filter(s=>s.requiresDedicatedVLAN).forEach(svc=>vlans.push(makeVLAN(domain,`${svc.name} Network`,'service',`Dedicated VLAN for ${svc.name}`,`Service VLAN`,'optional','dedicated',svc.applianceCount+(svc.requiresVIP?svc.vipCount:0),svc.notes||'',buf,bufPct)));
  if(wldVcenterVlan(wld)===IMPORT_VC_VLAN) vlans.push(makeVLAN(domain,IMPORT_VC_VLAN,'management','Management network of the imported vCenter','vCenter on a management VLAN different from the VCF one (9.1.2+)','mandatory','dedicated',1,'1 IP: existing vCenter',buf,bufPct));
  if(isImportWld(wld)) markImportExisting(wld,vlans,buf,bufPct);
  return markStretched(vlans,isStretched);
}

// Imported WLD: the host networks already exist (documented with their current VLAN/CIDR, flagged existing:true). When the
// vCenter runs on its own cluster, its IP and the NSX Manager IPs (existing or deployed by the import) live on ESXi Management.
const IMPORT_EXISTING_TYPES=['management','vm-network','vmotion','vsan','nfs','vsan-witness'];
function markImportExisting(wld,vlans,buf,bufPct){
  vlans.forEach(v=>{
    if(IMPORT_EXISTING_TYPES.includes(v.vlanType)||(v.vlanType.startsWith('nsx-')&&wld.importNsx==='existing')) v.existing=true;
  });
  const infra=wldInfraVlan(wld);
  if(infra==='Management VM Network') return;
  const v=vlans.find(x=>x.vlanName===infra); if(!v) return;
  const nsx=wldHasOwnNsxManager(wld)?(wld.nsxManagerMode==='clustered'?3:1)+1:0;
  const vc=wldVcenterVlan(wld)===infra?1:0, extra=vc+nsx;
  if(!extra) return;
  const rec=recommendCIDR(v.requiredIPs+extra,buf,bufPct);
  v.requiredIPs+=extra; v.recommendedCIDR=rec.recommendedCIDR; v.minimumCIDR=rec.recommendedCIDR;
  v.notes+=`${vc?' + vCenter':''}${nsx?` + ${nsx-1} NSX Mgr + VIP${wld.importNsx==='new'?' (deployed by the import)':''}`:''}`;
}

// VLAN row an appliance/VIP lives on. Falls back to a name-only match on purpose: Workload Domain appliances
// legitimately reference 'Management VM Network', a Management Domain row (see findOrphanApplianceVlans).
export function findApplianceVLAN(vlans, appDomain, vlanName){
  return vlans.find(v=>v.domain===appDomain&&v.vlanName===vlanName)||vlans.find(v=>v.vlanName===vlanName)||null;
}

// Placeholder hint derived from the real network address and mask: 10.0.1.0/24 → "10.0.1.x",
// 10.0.0.0/22 → "10.0.x.x". Returns '' when the VLAN has no valid CIDR yet.
export function getVLANPrefix(vlans, appDomain, vlanName){
  const vlan=findApplianceVLAN(vlans,appDomain,vlanName);
  const m=/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec((vlan?.cidr||'').trim());
  if(!m)return '';
  const net=ipToInt(m[1]); const prefix=Number(m[2]);
  if(net===null||prefix>32)return '';
  const mask=prefix===0?0:(~0<<(32-prefix))>>>0;
  const octets=intToIp((net&mask)>>>0).split('.');
  const fixed=Math.min(3,Math.floor(prefix/8));
  return [...octets.slice(0,fixed),...Array(4-fixed).fill('x')].join('.');
}
