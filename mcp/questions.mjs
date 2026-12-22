// Questions to put to the user before a plan is computed: the choices that change the result and that the need leaves out.
// A question disappears once its fields are given, or once the user explicitly leaves it to the default (useDefaultsFor).
// No dependency, no I/O. Defaults are read from core/ so that the question always shows what the engine would really use.
import * as Core from '../core/index.js';

export const QUESTION_IDS = ['addressing','naming','buffer','mgmtHosts','mgmtNsx','mgmtComponents','mgmtServicesNetwork',
  'workloadDomains','wldHosts','wldNsx','wldServices','wldImport','importChecklist'];

const TEXT = {
  fr:{
    addressing:'Quel espace d\'adressage (supernet, ex. 10.20.0.0/20) et quel premier VLAN ID ? Sans eux : tailles seules, aucune IP.',
    naming:'Quel code site (ex. par) et quel domaine DNS parent (ex. corp.example.com) ? Sans eux : aucun FQDN.',
    buffer:'Quelle marge de croissance pour dimensionner les subnets (%) ?',
    mgmtHosts:'Management Domain : combien de hosts, quel stockage (vSAN ESA, vSAN OSA, NFS, VMFS), un seul site ou stretched ?',
    mgmtNsx:'Management Domain : NSX Manager en 1 ou 3 nodes ? Des NSX Edges ?',
    mgmtComponents:'Quels composants déployer : VCF Operations (1 ou 3 nodes), VCF Automation (et 1 ou 3 nodes), logs, VCF Operations for Networks ?',
    mgmtServicesNetwork:'Composants VCF de management : réseau partagé avec les VM de management ou VLAN dédié ? En 9.1+, réserver les 30 IPs recommandées pour VCF Services Runtime (VMSP), ou le minimum de 12 ?',
    workloadDomains:'Y a-t-il des Workload Domains ? Combien, à déployer ou à importer (vCenter existant) ? Liste vide = Management Domain seul.',
    wldHosts:'Combien de hosts et quel stockage par Workload Domain ? (Stretched aussi, si le Management Domain l\'est ?)',
    wldNsx:'NSX des Workload Domains : manager dédié en 1 ou 3 nodes, ou partagé ? Pour un import : NSX nouveau, existant ou partagé ?',
    wldServices:'Workload Domains à déployer : NSX Edges ? VKS / Supervisor ? VLANs hosts dédiés ou partagés avec le Management Domain ?',
    wldImport:'vCenters importés : quelle version, où tourne la VM vCenter (sur son propre cluster ou sur le Management Domain), sur le même VLAN de management que VCF ou un VLAN séparé (9.1.2+), et quel overlay (sans TEP, TEP dédiés, vmk de management) ?',
    importChecklist:'Prérequis Broadcom de l\'import : lesquels sont confirmés ? Un prérequis non confirmé reste une erreur ou un avertissement dans le plan.',
  },
  en:{
    addressing:'Which address space (supernet, e.g. 10.20.0.0/20) and first VLAN ID? Without them: sizes only, no IP.',
    naming:'Which site code (e.g. par) and parent DNS domain (e.g. corp.example.com)? Without them: no FQDN.',
    buffer:'Which growth margin to size the subnets (%)?',
    mgmtHosts:'Management Domain: how many hosts, which storage (vSAN ESA, vSAN OSA, NFS, VMFS), single site or stretched?',
    mgmtNsx:'Management Domain: 1 or 3 NSX Manager nodes? Any NSX Edge?',
    mgmtComponents:'Which components: VCF Operations (1 or 3 nodes), VCF Automation (and 1 or 3 nodes), logs, VCF Operations for Networks?',
    mgmtServicesNetwork:'VCF management components: network shared with the management VMs, or dedicated VLAN? On 9.1+, reserve the 30 recommended VCF Services Runtime (VMSP) IPs, or the minimum of 12?',
    workloadDomains:'Any workload domain? How many, to deploy or to import (existing vCenter)? Empty list = Management Domain only.',
    wldHosts:'How many hosts and which storage per workload domain? (Stretched too, if the Management Domain is?)',
    wldNsx:'NSX of the workload domains: own manager with 1 or 3 nodes, or shared? For an import: new, existing or shared NSX?',
    wldServices:'Workload domains to deploy: NSX Edges? VKS / Supervisor? Host VLANs dedicated, or shared with the Management Domain?',
    wldImport:'Imported vCenters: which version, where does the vCenter VM run (its own cluster or the Management Domain), same management VLAN as VCF or a separate one (9.1.2+), and which overlay (no TEP, dedicated TEPs, management vmk)?',
    importChecklist:'Broadcom import prerequisites: which ones are confirmed? An unconfirmed one stays an error or a warning in the plan.',
  },
};

const at = (o, path) => path.split('.').reduce((v,k) => v?.[k], o);

// → [{id, text, domains:[names], fields:[{path, default}], checks:[{key, text}]}]
export function missingQuestions(need={}, {useDefaultsFor=[], lang='fr'}={}){
  const l = lang === 'en' ? 'en' : 'fr';
  const project = need.project||{}, mgmt = need.management||{}, addr = need.addressing||{}, wlds = need.workloadDomains;
  const version = project.vcfVersion ?? Core.DEFAULT_PROJECT.vcfVersion;
  const out = [];
  const ask = (id, fields, extra={}) => {
    if(!fields.length && !extra.checks?.length || useDefaultsFor.includes(id)) return;
    out.push({id, text:TEXT[l][id], domains:[], checks:[], ...extra, fields});
  };
  // Fields left out of one object, with the default the engine would take. An AZ split counts as a host count.
  const missing = (prefix, user, defaults, paths) => paths
    .filter(p => at(user,p) === undefined && !(p === 'hostCount' && user.az1HostCount !== undefined && user.az2HostCount !== undefined))
    .map(p => ({path:prefix+p, default:at(defaults,p)}));

  ask('addressing', [
    ...(addr.supernets?.length || addr.vlans?.some(v => v.cidr) ? [] : [{path:'addressing.supernets'}]),
    ...(addr.vlanIdStart !== undefined || addr.vlans?.some(v => v.vlanId) ? [] : [{path:'addressing.vlanIdStart'}]),
  ]);
  if(!project.fqdnSuffix) ask('naming', ['siteCode','parentDomain'].filter(k => !project[k]).map(k => ({path:`project.${k}`})));
  if(project.subnetBufferEnabled !== false) ask('buffer', missing('project.', project, Core.DEFAULT_PROJECT, ['subnetBufferPercent']));

  const m = paths => missing('management.', mgmt, Core.DEFAULT_MGMT, paths);
  ask('mgmtHosts', m(['hostCount','storageType','topologyMode']));
  ask('mgmtNsx', m(['nsxManagerMode','nsxEdgeDeployed']));
  ask('mgmtComponents', m([
    ...(mgmt.vcfOperations?.enabled === false ? [] : ['vcfOperations.mode']),
    'vcfAutomation.enabled', ...(mgmt.vcfAutomation?.enabled === false ? [] : ['vcfAutomation.mode']),
    'vcfOperationsForLogs.enabled', 'vcfOperationsForNetworks.enabled',
  ]));
  ask('mgmtServicesNetwork', m(['fleetPlacement', ...(Core.isVcf91Plus(version) ? ['svcRuntimeReserve30'] : [])]));

  if(wlds === undefined){ ask('workloadDomains', [{path:'workloadDomains'}]); return out; }

  // One question for all the domains that miss the same thing, whatever their number.
  const perDomain = (id, pick) => {
    const groups = new Map();
    wlds.forEach((w,i) => {
      const def = Core.defaultWorkloadDomain(i+1), {paths=[], checks=[]} = pick(w)||{};
      const fields = missing('workloadDomains[].', w, def, paths);
      if(!fields.length && !checks.length) return;
      const key = JSON.stringify([fields, checks]);
      if(!groups.has(key)) groups.set(key, {fields, checks, domains:[]});
      groups.get(key).domains.push(w.domainName || def.domainName);
    });
    groups.forEach(({fields, ...extra}) => ask(id, fields, extra));
  };
  const isImport = w => w.deployMode === 'import';
  perDomain('wldHosts', w => ({paths:['hostCount','storageType', ...(Core.isStretchedTopology(mgmt.topologyMode) ? ['topologyMode'] : [])]}));
  perDomain('wldNsx', w => {
    if(!isImport(w)) return {paths:w.nsxEnabled === false ? [] : ['nsxManagerMode']};
    // nsxManagerMode 'shared' alone is enough: the planner turns it into importNsx 'shared'.
    if(w.importNsx === undefined && w.nsxManagerMode === 'shared') return null;
    return {paths:['importNsx', ...(w.importNsx === undefined || w.importNsx === 'new' ? ['nsxManagerMode'] : [])]};
  });
  perDomain('wldServices', w => isImport(w) ? null : {paths:[...(w.nsxEnabled === false ? [] : ['edgeRequired']), 'vksEnabled', 'dedicatedVLANs']});
  perDomain('wldImport', w => isImport(w) ? {paths:['importVcVersion','importVcLocation', ...(Core.isVcf912Plus(version) ? ['importVcNetwork'] : []), 'importOverlay']} : null);
  perDomain('importChecklist', w => isImport(w) ? {checks:
    Core.importConfigsFor({...Core.defaultWorkloadDomain(1), ...w}, version)
      .filter(c => c.mode === 'check' && w.importChecklist?.[c.key] === undefined)
      .map(c => ({key:c.key, supported:c.ok, text:Core.translate(Core.translations, l, Core.importTextKey('imp', c.key, version))}))} : null);
  return out;
}

export function renderQuestions(questions, lang='fr'){
  const en = lang === 'en';
  const show = f => `\`${f.path}\`${f.default === undefined ? '' : ` (${en?'default':'défaut'}: ${f.default})`}`;
  return ['# No plan computed yet: questions for the user',
    `Ask the user ALL the questions below now, in one go, in their language, showing the defaults. Only the listed fields are missing: leave out of the wording what the user already said. Do not answer for them and do not pick a default yourself.
Then call create_plan again with the complete need (what they already said + the answers). Put a question id in useDefaultsFor only when the user said to keep its default or that they do not know.`,
    ...questions.map((q,i) => [`## ${i+1}. ${q.text}`, `id: \`${q.id}\`${q.domains.length ? ` — ${q.domains.join(', ')}` : ''}`,
      ...(q.fields.length ? [`fields: ${q.fields.map(show).join(', ')}`] : []),
      ...q.checks.map(c => `- \`importChecklist.${c.key}\` — ${c.supported ? '' : en ? 'must be ABSENT: ' : 'doit être ABSENT : '}${c.text}`)].join('\n')),
  ].join('\n\n');
}
