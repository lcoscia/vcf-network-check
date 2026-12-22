// Pure aggregation logic: rolls up VLAN/VIP/host data into per-domain summary cards.

import { effectiveHostCount, isStretchedTopology, logsLabel, isImportWld, wldHasEdge, vnaNodeCount } from './data.js?v=1.34.0';

// Host count plus the AZ1/AZ2 split (null when single-site) for the Overview card.
function hostFields(d){
  return {hostCount:effectiveHostCount(d),azHostCounts:isStretchedTopology(d.topologyMode)?[Number(d.az1HostCount)||0,Number(d.az2HostCount)||0]:null};
}

// ── DOMAIN SUMMARIES ─────────────────────────────────────────────
export function buildDomainSummaries(project,mgmt,workloads,vlans,vips){
  const summaries=[];
  const mgmtVlans=vlans.filter(v=>v.domain==='Management Domain');
  const services=[];
  if(mgmt.vcfOperations.enabled)services.push('VCF Operations');
  if(mgmt.vcfOperationsForLogs.enabled)services.push(logsLabel(project.vcfVersion,true));
  if(mgmt.vcfOperationsForNetworks.enabled)services.push('VCF Ops for Networks');
  if(mgmt.vcfAutomation.enabled)services.push('VCF Automation');
  if(mgmt.vcfIdentityBroker.enabled)services.push('VCF Identity Broker');
  if(mgmt.aviDeployed)services.push('AVI');
  if(mgmt.vksEnabled)services.push('VKS');
  if(vnaNodeCount(mgmt,project.vcfVersion))services.push('VNA');
  if(mgmt.hcxEnabled)services.push('HCX');
  summaries.push({domain:'Management Domain',domainType:'management',...hostFields(mgmt),enabledServices:services,vlanCount:mgmtVlans.length,totalIPCount:mgmtVlans.reduce((a,v)=>a+v.requiredIPs,0),vipCount:vips.filter(v=>v.domain==='Management Domain').length,notes:`${project.scenario} | ${mgmt.fleetPlacement}`});
  workloads.forEach(wld=>{
    const wVlans=vlans.filter(v=>v.domain===wld.domainName);
    const ws=[];
    if(wld.nsxEnabled)ws.push('NSX');if(wld.aviEnabled)ws.push('AVI');if(wld.vksEnabled)ws.push('VKS');if(wldHasEdge(wld))ws.push('Edge');if(vnaNodeCount(wld,project.vcfVersion))ws.push('VNA');if(wld.hcxEnabled)ws.push('HCX');
    summaries.push({domain:wld.domainName,domainType:isImportWld(wld)?'workload-import':'workload',...hostFields(wld),enabledServices:ws,vlanCount:wVlans.length,totalIPCount:wVlans.reduce((a,v)=>a+v.requiredIPs,0),vipCount:vips.filter(v=>v.domain===wld.domainName&&!v.reference).length,notes:wld.notes||wld.domainRole});
  });
  return summaries;
}
