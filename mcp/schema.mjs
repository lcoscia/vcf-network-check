// Input schemas of the MCP tools. Field names are those of the website / JSON export; unknown fields are refused so that
// a misspelt option is never silently ignored.
import { z } from 'zod';
import { parseCidr, ipToInt, VCF_VERSIONS, IMPORT_CONFIGS } from '../core/index.js';

const CHECKS = IMPORT_CONFIGS.filter(c => c.mode === 'check').map(c => c.key);
const count = (min,max) => z.number().int().min(min).max(max);
const ip = z.string().refine(v => ipToInt(v) !== null, 'expected an IPv4 address');
const cidr = z.string().refine(v => parseCidr(v) !== null, 'expected an IPv4 CIDR such as 10.20.0.0/22');

const topologyMode = z.enum(['single-site','vsan-stretched','stretched','partially-stretched'])
  .describe('single-site; vsan-stretched = vSAN stretched cluster on 2 AZs + witness; stretched = vMSC on a FC/NFS/iSCSI array (storageType vmfs or nfs), every network L2-stretched');
const storageType = z.enum(['vsan-esa','vsan-osa','nfs','vmfs']).describe('vmfs = FC or iSCSI SAN');
const azMode = z.enum(['per-az','stretched']);
const azNetworks = z.strictObject({hostMgmt:azMode.optional(), vmotion:azMode.optional(), vsan:azMode.optional(), hostTep:azMode.optional()})
  .describe('vsan-stretched only: one VLAN/subnet per AZ (Broadcom default) or one L2-stretched network');
const vksLBType = z.enum(['foundation','nsx-lb','avi']);
const additionalServices = z.array(z.strictObject({
  name:z.string().min(1), applianceCount:count(0,64).optional(), requiresDedicatedVLAN:z.boolean().optional(),
  requiresVIP:z.boolean().optional(), vipCount:count(0,64).optional(), notes:z.string().optional(),
})).describe('Any other VM needing IPs: backup, bastion, monitoring… Set requiresVIP together with vipCount');
const vksVPCs = z.array(z.strictObject({
  name:z.string(), type:z.enum(['supervisor','namespace']).default('namespace'),
  subnets:z.array(z.strictObject({name:z.string(), accessMode:z.enum(['private','public','private-tgw']), ipBlock:z.string().default(''), notes:z.string().default('')})).default([]),
}));
const hosts = {
  hostCount:count(1,256).optional().describe('Total ESXi hosts, both AZs included when stretched'),
  az1HostCount:count(1,128).optional().describe('Stretched only'), az2HostCount:count(1,128).optional().describe('Stretched only'),
  topologyMode:topologyMode.optional(), storageType:storageType.optional(), azNetworks:azNetworks.optional(),
  witnessDedicatedVsanVmk:z.boolean().optional(), tepInterfacesPerHost:count(1,4).optional(),
  vksEnabled:z.boolean().optional().describe('vSphere Kubernetes Service / Supervisor'), vksLBType:vksLBType.optional(), vksVPCs:vksVPCs.optional(),
  sspEnabled:z.boolean().optional().describe('vDefend Security Services Platform'), additionalServices:additionalServices.optional(),
  vpcConnectivity:z.enum(['centralized','distributed']).optional().describe('9.1+. distributed adds an external VLAN for the Distributed Transit Gateway'),
  vpcExternalIPs:count(1,4000).optional().describe('IPs of that external VLAN'),
  vnaNodeCount:count(0,2).optional().describe('9.1+, distributed connectivity or VLAN-backed VPC: Virtual Network Appliances for NAT / LB / DHCP. 2 = HA'),
  hcxEnabled:z.boolean().optional().describe('HCX Manager'),
};

const project = z.strictObject({
  projectName:z.string().optional(), customerName:z.string().optional(),
  vcfVersion:z.enum(VCF_VERSIONS).optional().describe('Default: the latest one'),
  scenario:z.enum(['vcf-standard','vcf-automation','vcf-automation-vks','consolidated-3node-vsan-esa','private-ai','custom']).optional(),
  deploymentType:z.enum(['greenfield','brownfield']).optional(),
  subnetBufferEnabled:z.boolean().optional(), subnetBufferPercent:count(0,200).optional().describe('Growth margin used to size subnets'),
  siteCode:z.string().regex(/^[a-z0-9-]+$/i).optional().describe('Site code of the Broadcom FQDN convention, e.g. "par" → par-m01-vc01'),
  instanceName:z.string().optional().describe('VCF instance short name, e.g. m01'),
  parentDomain:z.string().optional().describe('Parent DNS zone, e.g. corp.example.com (.local is not supported)'),
  fqdnSuffix:z.string().optional().describe('Child DNS zone; default <siteCode>.<parentDomain>'),
  fqdnPrefix:z.string().optional().describe('Only without siteCode'),
  dnsServers:z.array(z.string()).optional(), ntpServers:z.array(z.string()).optional(),
});

const management = z.strictObject({
  ...hosts,
  nsxManagerMode:z.enum(['standalone','clustered']).optional().describe('1 node, or 3 nodes; a VIP is reserved in both cases'),
  nsxEdgeDeployed:z.boolean().optional(), nsxEdgeNodeCount:count(1,32).optional(),
  fleetPlacement:z.enum(['shared-mgmt-vlan','dedicated-fleet-vlan','nsx-overlay-segment','nsx-vlan-segment']).optional()
    .describe('Network of the VCF management components: shared with the Management VM Network, dedicated VLAN, or dedicated VLAN + NSX overlay segment (needs NSX Edge). nsx-vlan-segment: 9.0 only'),
  aviDeployed:z.boolean().optional().describe('Avi Load Balancer controllers'), aviControllerCount:z.union([z.literal(1),z.literal(3)]).optional(),
  svcRuntimeReserve30:z.boolean().optional().describe('Reserve the 30 recommended Services Runtime IPs instead of the minimum of 12'),
  logMgmtExtraReplicas:count(0,20).optional(), logMgmtReplicaSize:z.enum(['small','medium','large']).optional(), realtimeMetricsExtraWorkers:count(0,20).optional(), realtimeMetricsEnabled:z.boolean().optional(),
  vcfOperations:z.strictObject({enabled:z.boolean().optional(), mode:z.enum(['standalone','enterprise']).optional().describe('1 node, or 3 nodes + VIP'), remoteCollectorCount:count(0,32).optional().describe('9.0 only'), cloudProxyEnabled:z.boolean().optional(), licenseServerEnabled:z.boolean().optional()}).optional(),
  vcfOperationsForLogs:z.strictObject({enabled:z.boolean().optional(), mode:z.enum(['standalone','clustered']).optional().describe('9.0 only'), workerCount:count(0,32).optional().describe('9.0 only'), integratedLBVIP:z.boolean().optional().describe('9.0 only')}).optional().describe('Log Management in 9.1+'),
  vcfOperationsForNetworks:z.strictObject({enabled:z.boolean().optional(), platformNodeCount:count(1,16).optional(), collectorCount:count(0,32).optional()}).optional(),
  vcfAutomation:z.strictObject({enabled:z.boolean().optional(), mode:z.enum(['standalone','clustered']).optional(), orchestratorMode:z.enum(['embedded','standalone']).optional(), orchestratorNodeCount:count(1,3).optional()}).optional(),
  vcfIdentityBroker:z.strictObject({enabled:z.boolean().optional(), mode:z.enum(['embedded','appliance']).optional(), haEnabled:z.boolean().optional().describe('9.0 only')}).optional(),
});

const workloadDomain = z.strictObject({
  domainName:z.string().trim().min(1).optional().describe('Default WLD-01, WLD-02…'),
  ...hosts,
  domainRole:z.enum(['standard-vi','platform-services','runtime-kubernetes','ai-workloads','mixed']).optional(),
  nsxEnabled:z.boolean().optional(),
  nsxManagerMode:z.enum(['shared','standalone','clustered']).optional().describe('shared = NSX Manager of the Management Domain'),
  vpcMode:z.enum(['full-stack','vlan-backed']).optional().describe('vlan-backed (9.1.1+): no Host TEP and no NSX Edge, an external VLAN instead'),
  edgeRequired:z.boolean().optional(), edgeNodeCount:count(1,32).optional(),
  dedicatedVLANs:z.boolean().optional().describe('false = host VLANs shared with the Management Domain'),
  sharedEdgeUplinks:z.boolean().optional(),
  aviEnabled:z.boolean().optional().describe('Avi Service Engines + VIP network'),
  deployMode:z.enum(['deploy','import']).optional().describe('import = existing vCenter imported by VCF Operations; its networks and IPs are kept, not allocated'),
  importVcVersion:z.enum(['8.0u3','9.0','9.1']).optional(), importVcLocation:z.enum(['self','mgmt']).optional().describe('Where the imported vCenter VM runs'),
  importNsx:z.enum(['new','existing','shared']).optional(), importOverlay:z.enum(['no-tep','dedicated-tep','mgmt-vmk']).optional(), importEdgeSync:z.boolean().optional(),
  importEsxVersion:z.enum(['same','8.0u3','9.0','9.1']).optional().describe('ESX version of the imported hosts; same = as the vCenter'),
  importVcNetwork:z.enum(['same','separate']).optional().describe('separate (9.1.2+) = vCenter on a management VLAN different from the VCF one'),
  importMgmtVmkPerHost:count(1,8).optional().describe('More than 1: 9.1.2+'), importVmotionVmkPerHost:count(1,8).optional().describe('More than 1: 9.1.2+'),
  importTwoNodeWitness:z.boolean().optional().describe('Two-node vSAN cluster with its witness'),
  importSharedNsxFrom:z.enum(['mgmt','wld']).optional().describe('With importNsx shared: NSX Manager of the Management Domain or of another workload domain'),
  importSharedNsxVersion:z.enum(['4.2','9.0','9.1']).optional().describe('With importSharedNsxFrom wld'),
  importChecklist:z.partialRecord(z.enum(CHECKS), z.boolean()).optional().describe('"Supported Import Configurations" lines to verify (see the import section of the plan). Set a key to true only when the user confirmed that the requirement is met, or that the unsupported configuration is absent'),
  notes:z.string().optional(),
});

const addressing = z.strictObject({
  supernets:z.array(cidr).optional().describe('Address space to carve all subnets from, e.g. ["10.20.0.0/20"]. Never invent it: without it the plan gives sizes only'),
  reservedSubnets:z.array(cidr).optional().describe('Parts of the supernets that are already used'),
  minimumSubnetPrefix:count(8,29).optional().describe('24 = no subnet smaller than a /24. Default: smallest mask that fits, with the growth margin'),
  vlanIdStart:count(1,4094).optional().describe('First VLAN ID; the others follow'), vlanIdStep:count(1,1000).optional(),
  gatewayPosition:z.enum(['first','last']).optional().describe('Default: first usable address'),
  firstHostOffset:count(1,250).optional().describe('First assigned host number, when the subnet is large enough. Default 10 (.10)'),
  vlans:z.array(z.strictObject({vlanName:z.string(), domain:z.string().optional(), vlanId:count(1,4094).optional(), cidr:cidr.optional(), gateway:ip.optional()}))
    .optional().describe('Values imposed by the user for a VLAN, by its exact name in the plan (create the plan once to see the names)'),
  fixedIPs:z.array(z.strictObject({name:z.string(), ip:ip.optional(), fqdn:z.string().optional()})).optional().describe('Values imposed for an appliance, VIP or host, by its name in the plan'),
});

export const lang = z.enum(['fr','en']).optional().describe('Language of notes and messages; default fr');
export const needShape = {
  project:project.optional(), management:management.optional(),
  workloadDomains:z.array(workloadDomain).max(24).optional().describe('One entry per VI workload domain; omit for a Management Domain only'),
  addressing:addressing.optional(),
};
