// Static reference constants: CIDR sizing table, gateway/spare IP overhead, and default project/domain templates.

export const CIDR_TABLE = [
  {prefix:29,usable:6},{prefix:28,usable:14},{prefix:27,usable:30},
  {prefix:26,usable:62},{prefix:25,usable:126},{prefix:24,usable:254},
  {prefix:23,usable:510},{prefix:22,usable:1022},{prefix:21,usable:2046},
  {prefix:20,usable:4094},
];
export const GATEWAY_SPARE = 2;

// JSON export envelope (v1.31.0) — read by the sibling "VCF Planning & Preparation" importer (core/np-import.js there).
export const EXPORT_SCHEMA=1;
export function exportMeta(version){ return {tool:'VCF Network Planner',version,schema:EXPORT_SCHEMA}; }

// Selectable versions, oldest first — single source for the Overview select, the default project and the MCP schema.
export const VCF_VERSIONS=['9.0','9.1','9.1.1','9.1.2'];
export const LATEST_VCF_VERSION=VCF_VERSIONS[VCF_VERSIONS.length-1];

export const DEFAULT_PROJECT={projectName:'',customerName:'',scenario:'vcf-standard',deploymentType:'greenfield',workloadDomainCount:1,subnetBufferEnabled:true,subnetBufferPercent:20,fqdnSuffix:'',fqdnPrefix:'',siteCode:'',instanceName:'',parentDomain:'',dnsServers:[],ntpServers:[],vcfVersion:LATEST_VCF_VERSION};

// 9.1.1 and 9.1.2 are maintenance releases (BoM / supportability fixes) on the same VCF Management
// Services architecture as 9.1 — every 9.1-branch IP/FQDN rule in this engine applies to any 9.1.x.
export function isVcf91Plus(vcfVersion){ return /^9\.1(\.|$)/.test(String(vcfVersion||'')); }
// 9.1.1+ (9.1.1, 9.1.2…): import of a vCenter defaults to a VLAN-backed VPC without TEPs (no overlay on the ESX
// management vmk), 2 hosts/AZ minimum for an imported stretched vSAN, no allow-all DFW rule on import.
export function isVcf911Plus(vcfVersion){
  const m=/^9\.1\.(\d+)/.exec(String(vcfVersion||''));
  return !!m && Number(m[1])>=1;
}

// 9.1.2+: import accepts several management / vMotion VMkernels per host, and a vCenter on a management VLAN of its own.
export function isVcf912Plus(vcfVersion){ return versionRank(vcfVersion)>=102; }
function versionRank(v){
  const m=/^9\.(\d+)(?:\.(\d+))?/.exec(String(v||''));
  return m?Number(m[1])*100+Number(m[2]||0):0;
}

// VCF 9.1+ renames "VCF Operations for Logs" to "Log Management" (a VCF services runtime service, no appliance).
// Field feedback (v1.30.0): every component label must follow the selected version. short = compact 9.0 form.
export function logsLabel(vcfVersion, short=false){
  return isVcf91Plus(vcfVersion) ? 'Log Management' : (short ? 'VCF Ops for Logs' : 'VCF Operations for Logs');
}

// Both stretched topologies split hosts across AZ1/AZ2; only 'vsan-stretched' has a vSAN Witness —
// a vMSC ('stretched', non-vSAN FC/NFS/iSCSI array) relies on the storage vendor's tiebreaker instead.
export function isStretchedTopology(topologyMode){ return topologyMode === 'vsan-stretched' || topologyMode === 'stretched'; }
export function hasVsanWitness(topologyMode){ return topologyMode === 'vsan-stretched'; }
// vMSC networking: "Stretch all Layer-2 Networks" is the only layout VCF Installer / SDDC Manager support for the
// initial Management Domain cluster (KB 417356) — every network uses the same VLAN ID and subnet on AZ1 and AZ2.
export function isStretchAllL2(topologyMode){ return topologyMode === 'stretched'; }

// Networks whose AZ layout is a design choice in a vSAN stretched cluster. Broadcom's 9.1 "vSAN Stretched Cluster
// Network Requirements" table has them per AZ (own VLAN/subnet on AZ1 and AZ2) — the default here; each can also be
// a single L2 network stretched across both AZs. VM Management is always stretched and has no choice.
export const AZ_NETWORK_KEYS = ['hostMgmt','vmotion','vsan','hostTep'];
export function defaultAzNetworks(){ return {hostMgmt:'per-az',vmotion:'per-az',vsan:'per-az',hostTep:'per-az'}; }

// 'per-az' | 'stretched' for a stretched domain, null when single-site. vMSC is always 'stretched' (KB 417356).
export function azNetworkMode(d, key){
  if(!isStretchedTopology(d.topologyMode)) return null;
  if(isStretchAllL2(d.topologyMode)) return 'stretched';
  return d.azNetworks?.[key] === 'stretched' ? 'stretched' : 'per-az';
}

// Recommended MTU per VLAN type (Broadcom 9.1 stretched network table + P&P workbook); '' when not documented.
export const RECOMMENDED_MTU = {'vpc-external':1500,management:1500,'vm-network':1500,fleet:1500,vmotion:9000,vsan:9000,nfs:9000,'nsx-tep':9000,'vsan-witness':1500};

// Single source of truth for a domain's host count. In stretched modes hostCount is only a stored
// convenience copy that may be stale (e.g. AZ fields left at their defaults), so derive AZ1+AZ2 instead.
// Number() guards against x-model.number yielding '' for a cleared field ('' + 4 === '4').
export function effectiveHostCount(d){
  if(isStretchedTopology(d.topologyMode)) return (Number(d.az1HostCount)||0)+(Number(d.az2HostCount)||0);
  return Number(d.hostCount)||0;
}
export const DEFAULT_MGMT={hostCount:4,nsxManagerMode:'clustered',fleetMode:'standalone',fleetPlacement:'shared-mgmt-vlan',svcRuntimeReserve30:false,svcRuntimeRangeStart:'',svcRuntimeRangeEnd:'',vcfaRangeStart:'',vcfaRangeEnd:'',logMgmtExtraReplicas:0,logMgmtReplicaSize:'medium',realtimeMetricsExtraWorkers:0,realtimeMetricsEnabled:false,vpcConnectivity:'centralized',vpcExternalIPs:16,vnaNodeCount:0,hcxEnabled:false,nsxEdgeDeployed:false,nsxEdgeNodeCount:2,aviDeployed:false,aviControllerCount:3,vksEnabled:false,vksLBType:'nsx-lb',sspEnabled:false,tepInterfacesPerHost:2,edgeUplinksDedicated:true,additionalServices:[],topologyMode:'single-site',az1HostCount:4,az2HostCount:4,witnessDedicatedVsanVmk:false,azNetworks:{hostMgmt:'per-az',vmotion:'per-az',vsan:'per-az',hostTep:'per-az'},storageType:'vsan-esa',vcfOperations:{enabled:true,mode:'enterprise',remoteCollectorCount:2,requiresDedicatedVLAN:false,cloudProxyEnabled:true,licenseServerEnabled:true},vcfOperationsForLogs:{enabled:true,mode:'clustered',workerCount:2,integratedLBVIP:true,requiresDedicatedVLAN:false},vcfOperationsForNetworks:{enabled:true,platformNodeCount:1,collectorCount:1,requiresDedicatedVLAN:false},vcfAutomation:{enabled:true,mode:'clustered',orchestratorMode:'embedded',orchestratorNodeCount:1,requiresDedicatedVLAN:false},vcfIdentityBroker:{enabled:true,mode:'appliance',haEnabled:false,requiresDedicatedVLAN:false},vksVPCs:[]};

// ── IMPORTED WORKLOAD DOMAIN (v1.32.0) ───────────────────────────
// VCF Operations › Add Workload Domain › Import a vCenter (TechDocs 9.1 "Import an Existing vCenter to Create a Workload
// Domain"; P&P workbook "Deploy Workload Domain" B10 = "Import Workload Domain", rows B23-B50). The vCenter, hosts, VDS and
// VMkernel networks already exist and are only documented (rows flagged existing:true); the import deploys nothing but
// NSX Manager (importNsx 'new'), unless the vCenter is already registered with one ('existing') or joins one ('shared').
export function isImportWld(d){ return d?.deployMode === 'import'; }
// NSX Manager rows exist for this WLD (new or already-deployed ones); 'shared' = no NSX Manager of its own.
export function wldHasOwnNsxManager(d){
  if(!d.nsxEnabled||d.nsxManagerMode==='shared') return false;
  return !isImportWld(d) || d.importNsx !== 'shared';
}
export function wldNsxManagerExisting(d){ return isImportWld(d) && d.importNsx === 'existing'; }
// Host TEP VMkernels: always for a deployed WLD with NSX; for an import only with dedicated TEPs — 9.1.1+ imports as a
// VLAN-backed VPC with no TEP ('no-tep'), 9.0/9.1.0 can run the overlay on the ESX management vmk ('mgmt-vmk').
export function wldHasHostTep(d){ return !!d.nsxEnabled && (isImportWld(d) ? d.importOverlay === 'dedicated-tep' : !isVlanBackedWld(d)); }
// New WLD as a VLAN-backed VPC (9.1.1+, TechDocs "VLAN Backed VPC Connectivity Model"): no Host TEP, no NSX Edge, an
// external VLAN + IP block carried by a Distributed VLAN Connection.
export function isVlanBackedWld(d){ return !isImportWld(d) && !!d.nsxEnabled && d.vpcMode === 'vlan-backed'; }
export function wldHasEdge(d){ return !!d.nsxEnabled && !!d.edgeRequired && !isVlanBackedWld(d); }
// External VLAN of a deployed WLD: VLAN-backed VPC, or full-stack VPC with Distributed connectivity (9.1+).
export function wldHasVpcExternal(d, vcfVersion){
  return !isImportWld(d) && !!d.nsxEnabled && isVcf91Plus(vcfVersion) && (isVlanBackedWld(d) || d.vpcConnectivity === 'distributed');
}
// Virtual Network Appliances (9.1+, stateful services of a Distributed Transit Gateway): 0, 1 or 2 nodes, 1 IP + 1 FQDN each.
// d = the Management Domain (no domainName) or a WLD.
export function vnaNodeCount(d, vcfVersion){
  const distributed = d.domainName === undefined ? d.vpcConnectivity === 'distributed' && isVcf91Plus(vcfVersion) : wldHasVpcExternal(d, vcfVersion);
  return distributed ? Math.min(2, Math.max(0, Math.floor(Number(d.vnaNodeCount)||0))) : 0;
}
export function aviControllerCount(mgmt){ return Number(mgmt.aviControllerCount) === 1 ? 1 : 3; }
// License Hub (vDefend + Avi): once per fleet, as soon as one domain uses SSP or Avi.
export function needsLicenseHub(mgmt, workloadDomains=[]){
  return !!mgmt.sspEnabled || !!mgmt.aviDeployed || workloadDomains.some(w => w.sspEnabled || w.aviEnabled);
}
// Network the WLD vCenter / NSX Managers sit on: the Management VM Network, or — for an imported vCenter that runs on its
// own cluster — the WLD's (existing) ESXi Management network.
export function wldInfraVlan(d){
  if(isImportWld(d) && d.importVcLocation === 'self') return azNetworkMode(d,'hostMgmt')==='per-az' ? 'ESXi Management — AZ1' : 'ESXi Management';
  return 'Management VM Network';
}
// 9.1.2+: the imported vCenter can sit on a management VLAN of its own (importVcNetwork 'separate').
export const IMPORT_VC_VLAN = 'vCenter Management (Import)';
export function wldVcenterVlan(d){ return isImportWld(d) && d.importVcNetwork === 'separate' ? IMPORT_VC_VLAN : wldInfraVlan(d); }
// Imported two-node vSAN cluster with its witness (VCF simple deployments).
export function isTwoNodeImport(d){
  return isImportWld(d) && !!d.importTwoNodeWitness && !isStretchedTopology(d.topologyMode) && (d.storageType === 'vsan-esa' || d.storageType === 'vsan-osa');
}
export function wldHasWitness(d){ return hasVsanWitness(d.topologyMode) || isTwoNodeImport(d); }
// VMkernels of one type per imported host ('importMgmtVmkPerHost' | 'importVmotionVmkPerHost'), 1 elsewhere.
export function importVmkPerHost(d, key){ return isImportWld(d) ? Math.max(1, Math.floor(Number(d[key])||0)) : 1; }
export function importEsxVersion(d){ return !d.importEsxVersion || d.importEsxVersion === 'same' ? d.importVcVersion : d.importEsxVersion; }
// NSX branch of the shared NSX Manager an imported vCenter joins: the Management Domain's, or the one entered for another WLD.
export function importSharedNsxVersion(d, vcfVersion){
  return d.importSharedNsxFrom === 'wld' ? (d.importSharedNsxVersion||'9.1') : (isVcf91Plus(vcfVersion) ? '9.1' : '9.0');
}

// TechDocs 9.1 "Import an Existing vCenter…", table "Supported Import Configurations" (one entry per line, same order)
// preceded by the prerequisites of the page. Texts: core/i18n.js imp.<key>; val.imp.<key> when an item is not verified.
//   ok    true = Supported column, false = Not Supported column
//   mode  'info' = to read; 'check' = to verify by the user (importChecklist[key], unchecked → validation message `sev`);
//         'auto' = evaluated from the form (core/validation.js importWldChecks)
//   min / max  VCF target versions the line applies to; when(wld) = only relevant for that import
const notNewNsx = w => w.importNsx !== 'new';
const TD = 'TechDocs 9.1';
export const IMPORT_CONFIGS = [
  {key:'versions',        cat:'prereq', ok:true, mode:'check', sev:'error',   src:TD},
  {key:'upgradePath',     cat:'prereq', ok:true, mode:'check', sev:'warning', src:TD},
  {key:'ssh',             cat:'prereq', ok:true, mode:'check', sev:'error',   src:TD},
  {key:'lowerFqdn',       cat:'prereq', ok:true, mode:'check', sev:'error',   src:TD},
  {key:'nsx443',          cat:'prereq', ok:true, mode:'check', sev:'error',   src:TD, when:notNewNsx},
  {key:'nsxSan',          cat:'prereq', ok:true, mode:'check', sev:'error',   src:TD, when:notNewNsx},

  {key:'space',           cat:'storage', ok:true, mode:'info', src:TD},
  {key:'sharedDatastore', cat:'storage', ok:true, mode:'info', src:TD},
  {key:'storageTypes',    cat:'storage', ok:true, mode:'info', src:TD},
  {key:'stretched3',      cat:'storage', ok:true, mode:'auto', src:TD, max:'9.1'},
  {key:'stretched2',      cat:'storage', ok:true, mode:'auto', src:TD, min:'9.1.1'},
  {key:'twoNode',         cat:'storage', ok:true, mode:'auto', src:TD},
  {key:'osaDedup',        cat:'storage', ok:true, mode:'info', src:TD},
  {key:'osaCompression',  cat:'storage', ok:true, mode:'info', src:TD},

  {key:'vds8',            cat:'network', ok:true, mode:'check', sev:'error', src:`${TD} / KB 408239`},
  {key:'ports',           cat:'network', ok:true, mode:'info', src:TD},
  {key:'tempIp',          cat:'network', ok:true, mode:'info', src:TD},
  {key:'staticVmkOk',     cat:'network', ok:true, mode:'info', src:TD},
  {key:'sharedPortGroup', cat:'network', ok:true, mode:'info', src:TD},
  {key:'tepAddressing',   cat:'network', ok:true, mode:'info', src:TD},
  {key:'vmotionNetwork',  cat:'network', ok:true, mode:'info', src:TD},
  {key:'lacp',            cat:'network', ok:true, mode:'info', src:TD},
  {key:'noVss',           cat:'network', ok:true, mode:'check', sev:'warning', src:`${TD} / KB 427706`},
  {key:'pnic10',          cat:'network', ok:true, mode:'info', src:TD},
  {key:'sharedVds',       cat:'network', ok:true, mode:'info', src:TD},
  {key:'dnsFwdRev',       cat:'network', ok:true, mode:'check', sev:'error', src:`${TD} / KB 425102`},
  {key:'nsxMultiVc',      cat:'network', ok:true, mode:'info', src:TD},
  {key:'nsxSameSegment',  cat:'network', ok:true, mode:'info', src:TD},
  {key:'nsxFederation',   cat:'network', ok:true, mode:'info', src:TD},
  {key:'nsxEdges',        cat:'network', ok:true, mode:'info', src:TD},
  {key:'nsxOtherSegment', cat:'network', ok:true, mode:'info', src:TD},
  {key:'pnic1',           cat:'network', ok:true, mode:'info', src:TD},
  {key:'multiVmk',        cat:'network', ok:true, mode:'auto', src:TD, min:'9.1.2'},
  {key:'vcOtherVlan',     cat:'network', ok:true, mode:'auto', src:TD, min:'9.1.2'},
  {key:'cisco',           cat:'network', ok:false, mode:'info', src:TD},
  {key:'noVds',           cat:'network', ok:false, mode:'info', src:TD},
  {key:'customDvpg',      cat:'network', ok:false, mode:'check', sev:'warning', src:TD},
  {key:'customPorts',     cat:'network', ok:false, mode:'info', src:TD},
  {key:'portsKo',         cat:'network', ok:false, mode:'info', src:TD},
  {key:'staticVmk',       cat:'network', ok:false, mode:'check', sev:'error', src:TD},
  {key:'multiNsx',        cat:'network', ok:false, mode:'check', sev:'error', src:TD, when:w=>w.importNsx==='existing'},
  {key:'multiNicVmotion', cat:'network', ok:false, mode:'check', sev:'error', src:`${TD} / KB 2007476`},
  {key:'singleVmkPerType',cat:'network', ok:false, mode:'check', sev:'error', src:TD, max:'9.1.1'},

  {key:'vcSelf',          cat:'compute', ok:true, mode:'info', src:TD},
  {key:'vcMgmt',          cat:'compute', ok:true, mode:'info', src:TD},
  {key:'configProfiles',  cat:'compute', ok:true, mode:'info', src:TD},
  {key:'vlcmOk',          cat:'compute', ok:true, mode:'info', src:TD},
  {key:'drsOk',           cat:'compute', ok:true, mode:'info', src:TD},
  {key:'standaloneHosts', cat:'compute', ok:true, mode:'info', src:TD},
  {key:'supervisor',      cat:'compute', ok:true, mode:'info', src:TD},
  {key:'supervisorAvi',   cat:'compute', ok:true, mode:'info', src:TD},
  {key:'noElm',           cat:'compute', ok:false, mode:'check', sev:'error', src:TD},
  {key:'otherInstanceNsx',cat:'compute', ok:false, mode:'check', sev:'error', src:TD, when:w=>w.importNsx==='shared'},
  {key:'vlcmImages',      cat:'compute', ok:false, mode:'check', sev:'error', src:TD},
  {key:'drsFull',         cat:'compute', ok:false, mode:'check', sev:'error', src:TD},
  {key:'allClusters',     cat:'compute', ok:false, mode:'check', sev:'warning', src:TD},
  {key:'allTogether',     cat:'compute', ok:false, mode:'info', src:TD},
  {key:'noVcha',          cat:'compute', ok:false, mode:'check', sev:'error', src:TD},
  {key:'notSddcManaged',  cat:'compute', ok:false, mode:'check', sev:'error', src:TD},
];
export const IMPORT_CATEGORIES = ['prereq','storage','network','compute'];
// Lines that apply to this target version and this import.
export function importConfigsFor(wld, vcfVersion){
  const r = versionRank(vcfVersion);
  return IMPORT_CONFIGS.filter(c => (!c.min || r >= versionRank(c.min)) && (!c.max || r <= versionRank(c.max)) && (!c.when || c.when(wld)));
}
// Minimum versions differ between a 9.0 and a 9.1 target: i18n key suffix.
export function importTextKey(prefix, key, vcfVersion){ return `${prefix}.${key}${key === 'versions' && !isVcf91Plus(vcfVersion) ? '.90' : ''}`; }
export const MAX_VI_WLDS = 24;
