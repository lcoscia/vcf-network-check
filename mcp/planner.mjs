// Headless planner on top of core/ (same engine as the website): builds the VLAN / appliance / VIP / host rows, then —
// what the website leaves to the user — allocates subnets, VLAN IDs, IPs and FQDNs. No dependency, no I/O.
import * as Core from '../core/index.js';

const MGMT = 'Management Domain';
const clone = o => JSON.parse(JSON.stringify(o));
const isObj = o => o && typeof o === 'object' && !Array.isArray(o);
export function deepMerge(base, patch){
  const out = {...base};
  for(const [k,v] of Object.entries(patch||{})) if(v !== undefined) out[k] = isObj(v) && isObj(base?.[k]) ? deepMerge(base[k], v) : clone(v);
  return out;
}
const translator = lang => (k,v) => Core.translate(Core.translations, lang==='en'?'en':'fr', k, v);
const vkey = v => `${v.domain}|${v.vlanName}`;
const itemName = r => r.applianceName ?? r.vipName ?? r.hostName;
// Identity of a row across plan versions. Host names are numbered over both AZs, so adding a host to AZ1 renames those
// of AZ2: a host is followed by its AZ and position instead (single-site = AZ1).
const itemKey = r => r.hostName ? `${r.domain}|host ${r.az||'AZ1'} #${r.azIndex}` : `${r.domain}|${itemName(r)}`;

// ── Need → rows ─────────────────────────────────────────────────
// need = {project, management, workloadDomains[], addressing} with the website's field names, all optional.

// "8 hosts, stretched" without an AZ split → 4 + 4.
function splitAz(user, label, notes){
  if(!Core.isStretchedTopology(user.topologyMode) || user.hostCount === undefined) return user;
  const a = user.az1HostCount, b = user.az2HostCount, n = user.hostCount;
  if(a !== undefined && b !== undefined){
    if(a+b !== n) throw new Error(`${label}: hostCount (${n}) ≠ az1HostCount + az2HostCount (${a+b}).`);
    return user;
  }
  const az1 = a ?? (b !== undefined ? n-b : n/2);
  const az2 = n-az1;
  if(!Number.isInteger(az1) || az1 < 1 || az2 < 1) throw new Error(`${label}: cannot split ${n} hosts across AZ1/AZ2 — give az1HostCount and az2HostCount.`);
  if(a === undefined && b === undefined) notes.push(`${label}: ${n} hosts split ${az1} (AZ1) + ${az2} (AZ2)`);
  return {...user, az1HostCount:az1, az2HostCount:az2};
}

// Same as ensureVKSVPCDefaults() in index.html: VKS + Avi needs a Supervisor Service VPC.
function ensureVpcs(d, name){
  if(!d.vksEnabled || d.vksLBType !== 'avi' || d.vksVPCs?.length) return;
  d.vksVPCs = [{id:Core.newId(), name, type:'supervisor', subnets:[
    {id:Core.newId(), name:'Private', accessMode:'private', ipBlock:'', notes:'Avi Service Engine data interfaces + Supervisor workloads.'},
    {id:Core.newId(), name:'Public (External VIPs)', accessMode:'public', ipBlock:'', notes:'Routable VIP pool — Avi allocates Supervisor/Ingress VIPs from here.'},
  ]}];
}

const KEY_CHOICES = {
  project:['vcfVersion'],
  management:['hostCount','topologyMode','storageType','nsxManagerMode','nsxEdgeDeployed','fleetPlacement'],
  workload:['hostCount','topologyMode','storageType','nsxManagerMode','edgeRequired','vksEnabled'],
  import:['hostCount','storageType','importVcVersion','importEsxVersion','importVcLocation','importNsx','importOverlay'],
};

function buildDomains(need){
  const notes = [];
  const project = deepMerge(Core.DEFAULT_PROJECT, need.project);
  const mgmtUser = splitAz(need.management||{}, MGMT, notes);
  const mgmt = deepMerge(Core.DEFAULT_MGMT, mgmtUser);
  const wldUsers = (need.workloadDomains||[]).map((w,i) => splitAz(w, w.domainName||`WLD ${i+1}`, notes));
  const wlds = wldUsers.map((w,i) => {
    const d = deepMerge(Core.defaultWorkloadDomain(i+1), w);
    if(Core.isImportWld(d)){ // same as setDeployMode() in index.html
      d.nsxEnabled = true;
      if(w.nsxManagerMode === 'shared' && w.importNsx === undefined) d.importNsx = 'shared';
      if(w.nsxManagerMode === undefined || w.nsxManagerMode === 'shared') d.nsxManagerMode = 'clustered';
    }
    return d;
  });
  const names = wlds.map(w => w.domainName.trim().toLowerCase());
  const dup = names.find((n,i) => n === MGMT.toLowerCase() || names.indexOf(n) !== i);
  if(dup) throw new Error(`Workload domain name "${dup}" is used twice or reserved.`);
  for(const d of [mgmt,...wlds]){
    if(Core.isStretchedTopology(d.topologyMode)) d.hostCount = Core.effectiveHostCount(d);
    for(const s of d.additionalServices) Object.assign(s, {id:Core.newId(), type:'custom', applianceCount:1, requiresDedicatedVLAN:false, requiresVIP:false, vipCount:0, notes:'', ...s});
  }
  ensureVpcs(mgmt, 'Supervisor Service VPC');
  wlds.forEach(w => ensureVpcs(w, `${w.domainName} Supervisor Service VPC`));
  const sug = Core.proposedFqdnSuffix(project);
  if(sug && !project.fqdnSuffix){ project.fqdnSuffix = sug; project._fqdnSuffixAuto = sug; }
  project.workloadDomainCount = wlds.length;

  const defaulted = (label, keys, user, d) => {
    const l = keys.filter(k => user[k] === undefined && !(k === 'hostCount' && user.az1HostCount !== undefined)).map(k => `${k}=${d[k]}`);
    if(l.length) notes.push(`${label} (defaults): ${l.join(', ')}`);
  };
  defaulted('Project', KEY_CHOICES.project, need.project||{}, project);
  defaulted(MGMT, KEY_CHOICES.management, mgmtUser, mgmt);
  if(!wlds.length) notes.push('No workload domain requested: Management Domain only');
  wlds.forEach((w,i) => defaulted(w.domainName, Core.isImportWld(w) ? KEY_CHOICES.import : KEY_CHOICES.workload, wldUsers[i], w));
  return {project, mgmt, wlds, notes};
}

function buildRows({project, mgmt, wlds}, t){
  return {
    vlans:[...Core.buildManagementVLANs(mgmt,project,wlds,t), ...wlds.flatMap(w => Core.buildWorkloadVLANs(w,project,t))],
    appliances:[...Core.buildManagementAppliances(mgmt,project,t,wlds), ...wlds.flatMap(w => Core.buildWorkloadAppliances(w,t,project))],
    vips:[...Core.buildManagementVIPs(mgmt,project), ...wlds.flatMap(w => Core.buildWorkloadVIPs(w))],
    hosts:Core.buildHostInventory(mgmt,wlds),
  };
}

// ── Address allocation ──────────────────────────────────────────
// Rows standing for a contiguous block rather than one IP (sizes documented in core/reference.js and the row notes).
function blockSize(name){
  if(/^ssp-node-pool/.test(name)) return 9;
  if(/^ssp-service-pool/.test(name)) return 5;
  if(/^vks-supervisor/.test(name)) return 5;
  if(name === 'license-hub-pool-01') return 2; // + license-hub-kafka-01, its second IP
  if(name === 'license-hub-controller' || name === 'license-hub-worker') return 4; // 9.0: node pool, service pool
  return 1;
}
// VIP rows that are not one plain IP of their VLAN.
function vipException(v, project){
  if(v.vipName === 'VCF Automation VIP' && Core.isVcf91Plus(project.vcfVersion)) return {sameAs:'vcf-automation-01'};
  if(/VKS (Supervisor|Ingress)/.test(v.vipName)) return {reason:'allocated by the VKS load balancer from its own VIP / external IP block'};
  if(/VIP Pool$/.test(v.vipName)) return {reason:'pool: remaining addresses of the VLAN range'};
  return null;
}
const POOL_ONLY = ['vmotion','vsan','nfs','nsx-tep','nsx-edge-uplink1','nsx-edge-uplink2','vpc-external'];

const cidrText = c => `${Core.intToIp(c.network)}/${c.prefix}`;
function mustCidr(text, what){
  const c = Core.parseCidr(text);
  if(!c) throw new Error(`${what}: invalid CIDR "${text}" (expected e.g. 10.20.0.0/22).`);
  return c;
}
const ipBefore = ip => { const n = Core.ipToInt(ip||''); return n === null ? null : Core.intToIp(n-1); };
const overlaps = (a,b) => a.network <= b.broadcast && b.network <= a.broadcast;

// Addresses of one subnet; a WLD row sharing a Management VLAN works on the same Subnet object.
class Subnet {
  constructor(cidr, gateway, firstHost, need){
    this.c = cidr; this.taken = new Set([gateway]);
    const from = cidr.network + firstHost;
    this.from = from + need - 1 <= cidr.lastUsable ? from : cidr.firstUsable;
  }
  free(n){ return n >= this.c.firstUsable && n <= this.c.lastUsable && !this.taken.has(n); }
  isFree(start, count){ for(let i=0;i<count;i++) if(!this.free(start+i)) return false; return true; }
  take(start, count){ for(let i=0;i<count;i++) this.taken.add(start+i); return start; }
  // First contiguous run from the preferred start, then from the beginning of the subnet; null when full.
  alloc(count){
    for(const from of [this.from, this.c.firstUsable])
      for(let s=from; s+count-1 <= this.c.lastUsable; s++) if(this.isFree(s,count)) return this.take(s,count);
    return null;
  }
}

// What has to be placed on each VLAN row: reserved ranges, then appliances, VIPs and hosts.
function placements(rows, project, plan){
  const map = new Map(rows.vlans.map(v => [v, {pieces:[], items:0}]));
  const unassigned = [];
  const rowOf = r => Core.findApplianceVLAN(rows.vlans, r.domain, r.vlan);
  const add = (v, piece) => { const m = map.get(v); m.pieces.push(piece); m.items += piece.count; };
  const reserve = (appName, key, label, count) => {
    const app = rows.appliances.find(a => a.applianceName === appName), v = app && rowOf(app);
    if(v) add(v, {kind:'reserved', key, label, count});
  };
  if(plan){
    reserve('fleet-01', 'svcRuntime', 'VCF Services Runtime node pool', plan.pool.size);
    if(plan.vcfa.enabled) reserve('vcf-automation-01', 'vcfa', 'VCF Automation nodes', plan.vcfa.required);
  }
  for(const row of [...rows.appliances, ...rows.vips, ...rows.hosts]){
    const name = itemName(row);
    if(row.staticIPRequired === false) continue; // embedded Identity Broker: no IP
    if(name === 'license-hub-kafka-01') continue; // placed with license-hub-pool-01
    if(row.existing){ unassigned.push({row, name, reason:'existing component: keeps its current IP'}); continue; }
    const ex = row.vipName !== undefined ? vipException(row, project) : null;
    if(ex){ unassigned.push({row, name, ...ex}); continue; }
    const v = rowOf(row);
    if(!v){ unassigned.push({row, name, reason:`no VLAN named ${row.vlan}`}); continue; }
    if(v.existing){ unassigned.push({row, name, reason:`existing network ${v.vlanName}: pick a free IP with the network team`}); continue; }
    add(v, {kind:'item', row, name, count:blockSize(name), next:name === 'license-hub-pool-01' ? rows.appliances.find(a => a.applianceName === 'license-hub-kafka-01') : null});
  }
  return {map, unassigned};
}

function allocate(dom, rows, addressing, soft, notes){
  const {project, mgmt} = dom;
  // "X" ⇄ "X — AZ1" when a domain becomes stretched or back (vlanEditFor() in index.html).
  const AZ1 = ' — AZ1', softVlan = v => soft && (soft.vlans.get(vkey(v)) || soft.vlans.get(v.az === 'AZ1' ? vkey(v).slice(0,-AZ1.length) : vkey(v)+AZ1));
  const a = addressing||{};
  const plan = Core.buildMgmtServicesPlan(mgmt, project);
  const {map, unassigned} = placements(rows, project, plan);
  const warnings = [];

  // Workload VLANs flagged "shared" reuse the Management VLAN of the same name.
  const sharedWith = new Map();
  rows.vlans.forEach(v => {
    if(v.domain === MGMT || v.scope !== 'shared' || v.existing) return;
    const m = rows.vlans.find(x => x.domain === MGMT && x.vlanName === v.vlanName);
    if(m) sharedWith.set(v, m);
  });
  const ownNeed = v => Math.max(Number(v.requiredIPs)||0, map.get(v).items);
  const needOf = v => ownNeed(v) + [...sharedWith].filter(([,m]) => m === v).reduce((s,[w]) => s+ownNeed(w), 0);

  // Overrides given by the user, by VLAN name and optional domain.
  const over = new Map();
  for(const o of a.vlans||[]){
    const hits = rows.vlans.filter(v => v.vlanName.toLowerCase() === o.vlanName.toLowerCase() && (!o.domain || v.domain.toLowerCase() === o.domain.toLowerCase()));
    if(!hits.length) throw new Error(`addressing.vlans: no VLAN "${o.vlanName}"${o.domain?` in ${o.domain}`:''}. Available: ${rows.vlans.map(v => `${v.domain} / ${v.vlanName}`).join('; ')}`);
    if(hits.length > 1) throw new Error(`addressing.vlans: "${o.vlanName}" exists in ${hits.map(v=>v.domain).join(', ')} — add the domain.`);
    if(sharedWith.has(hits[0])) throw new Error(`addressing.vlans: ${vkey(hits[0])} shares the Management Domain VLAN — override that one.`);
    over.set(hits[0], {...over.get(hits[0]), ...o});
  }

  // 1. Subnets: user CIDR → previous CIDR if still large enough → carved from the supernets, largest first.
  const supernets = (a.supernets||[]).map(s => mustCidr(s, 'addressing.supernets'));
  const used = (a.reservedSubnets||[]).map(s => mustCidr(s, 'addressing.reservedSubnets'));
  const cidrs = new Map(), todo = [];
  const prefixFor = v => {
    const rec = Number(Core.recommendCIDR(needOf(v), project.subnetBufferEnabled, project.subnetBufferPercent).recommendedCIDR.slice(1));
    return Math.min(rec, a.minimumSubnetPrefix ?? 32);
  };
  const own = rows.vlans.filter(v => !sharedWith.has(v));
  own.forEach(v => {
    const cidr = over.get(v)?.cidr;
    if(!cidr) return;
    const c = mustCidr(cidr, `addressing.vlans ${v.vlanName}`);
    if(!v.existing && c.lastUsable-c.firstUsable < needOf(v)) warnings.push(`${vkey(v)}: ${cidrText(c)} is too small for ${needOf(v)} IPs + gateway`);
    cidrs.set(v,c); used.push(c);
  });
  own.forEach(v => {
    if(cidrs.has(v)) return;
    const prev = Core.parseCidr(softVlan(v)?.cidr);
    if(prev && (v.existing || (prev.prefix <= prefixFor(v) && !used.some(u => overlaps(u,prev))))){ cidrs.set(v,prev); used.push(prev); }
    else if(!v.existing) todo.push({v, prefix:prefixFor(v)});
  });
  if(supernets.length){
    todo.sort((x,y) => x.prefix-y.prefix); // stable: row order within one size
    for(const {v,prefix} of todo){
      const size = 2**(32-prefix);
      let hit = null;
      for(const s of supernets){
        for(let n = Math.ceil(s.network/size)*size; n+size-1 <= s.broadcast && !hit;){
          const c = Core.parseCidr(`${Core.intToIp(n)}/${prefix}`);
          const clash = used.find(u => overlaps(u,c));
          if(!clash) hit = c; else n = Math.max(n+size, Math.ceil((clash.broadcast+1)/size)*size);
        }
        if(hit) break;
      }
      if(!hit){
        const total = todo.reduce((sum,x) => sum+2**(32-x.prefix), 0);
        throw new Error(`Supernets ${a.supernets.join(', ')} are too small or fragmented: ${todo.length} subnets to place = ${total} addresses (at least a /${32-Math.ceil(Math.log2(total))}), no room for ${v.domain} / ${v.vlanName} (/${prefix}).`);
      }
      cidrs.set(v,hit); used.push(hit);
    }
  } else if(todo.length) notes.push(`No supernet given: ${todo.length} VLAN(s) sized but without CIDR / IP addresses`);

  // 2. VLAN IDs: user → previous → sequence. An overlay segment has none.
  const ids = new Set();
  own.forEach(v => { const id = over.get(v)?.vlanId; if(id !== undefined){ v.vlanId = String(id); ids.add(Number(id)); } });
  own.forEach(v => { const id = softVlan(v)?.vlanId; if(!v.vlanId && id && !ids.has(Number(id))){ v.vlanId = String(id); ids.add(Number(id)); } });
  if(a.vlanIdStart !== undefined){
    let id = a.vlanIdStart;
    own.filter(v => !v.vlanId && !v.existing && v.vlanType !== 'overlay').forEach(v => {
      while(ids.has(id)) id += a.vlanIdStep ?? 1;
      if(id > 4094) throw new Error('VLAN ID sequence exceeds 4094 — lower vlanIdStart or vlanIdStep.');
      v.vlanId = String(id); ids.add(id);
    });
  } else if(own.some(v => !v.vlanId && !v.existing && v.vlanType !== 'overlay')) notes.push('No vlanIdStart given: some VLAN IDs are left empty');

  // 3. Fixed IPs / FQDNs.
  const all = [...rows.appliances, ...rows.vips, ...rows.hosts];
  const fixed = new Map();
  for(const f of a.fixedIPs||[]){
    const hits = all.filter(r => itemName(r).toLowerCase() === f.name.toLowerCase());
    if(!hits.length) throw new Error(`addressing.fixedIPs: no appliance, VIP or host named "${f.name}".`);
    if(f.ip && Core.ipToInt(f.ip) === null) throw new Error(`addressing.fixedIPs: invalid IP "${f.ip}" for ${f.name}.`);
    fixed.set(hits[0], f);
  }

  // 4. IPs. Management rows come first, so shared workload rows continue in the same subnet.
  const subnets = new Map(), reserved = [];
  for(const v of rows.vlans){
    const main = sharedWith.get(v) || v, c = cidrs.get(main);
    if(!c) continue;
    v.cidr = cidrText(c);
    if(main !== v){ v.vlanId = main.vlanId; v.gateway = main.gateway; }
    else {
      const gw = over.get(v)?.gateway ?? softVlan(v)?.gateway;
      const auto = v.existing ? '' : Core.intToIp(a.gatewayPosition === 'last' ? c.lastUsable : c.firstUsable);
      v.gateway = gw && Core.ipInCidr(Core.gatewayIP(gw), v.cidr) ? gw : auto;
    }
    if(v.existing) continue;
    if(!subnets.has(main)) subnets.set(main, new Subnet(c, Core.ipToInt(Core.gatewayIP(main.gateway)), a.firstHostOffset ?? 10, needOf(main)));
    const net = subnets.get(main);
    const before = new Set(net.taken);
    const {pieces} = map.get(v);

    const place = useSoft => {
      net.taken = new Set(before);
      const out = new Map();
      // Fixed positions first, so that automatic ones flow around them.
      for(const p of pieces){
        const hard = p.kind === 'item' ? fixed.get(p.row)?.ip || ipBefore(fixed.get(p.next)?.ip) : null;
        const prev = useSoft ? (p.kind === 'item' ? soft.items.get(itemKey(p.row))?.ip : soft.ranges[p.key]) : null;
        const n = Core.ipToInt(hard || prev || '');
        if(n === null) continue;
        if(net.isFree(n, p.count)) out.set(p, net.take(n, p.count));
        else if(hard) warnings.push(`${p.name}: requested IP ${hard} is outside ${v.vlanName} (${v.cidr}), reserved or already used — kept as requested, see validation`), out.set(p, n);
        else return null; // previous layout no longer fits
      }
      for(const p of pieces) if(!out.has(p)){ const n = net.alloc(p.count); if(n === null){ if(useSoft) return null; warnings.push(`${v.vlanName}: no room left for ${p.name||p.label} (${p.count} IP)`); } else out.set(p, n); }
      return out;
    };
    let placed = soft ? place(true) : null;
    if(!placed){ if(soft && pieces.length) notes.push(`${v.domain} / ${v.vlanName}: addresses renumbered, the previous layout no longer fits`); placed = place(false); }

    let lo = Infinity, hi = -Infinity;
    placed.forEach((n,p) => {
      const end = n+p.count-1;
      if(n < c.network || end > c.broadcast) return;
      lo = Math.min(lo,n); hi = Math.max(hi,end);
      if(p.kind === 'reserved'){
        const r = {key:p.key, label:p.label, vlan:v.vlanName, start:Core.intToIp(n), end:Core.intToIp(end), count:p.count};
        reserved.push(r);
        if(p.key === 'svcRuntime'){ mgmt.svcRuntimeRangeStart = r.start; mgmt.svcRuntimeRangeEnd = r.end; }
        if(p.key === 'vcfa'){ mgmt.vcfaRangeStart = r.start; mgmt.vcfaRangeEnd = r.end; }
      }
    });
    placed.forEach((n,p) => { if(p.kind === 'item'){ p.row.ipAddress = Core.intToIp(n); if(p.next) p.next.ipAddress = Core.intToIp(n+1); else if(p.count > 1) p.row.ipRangeEnd = Core.intToIp(n+p.count-1); } });
    // VLAN range: network pool / IP pool VLANs are one block; elsewhere it covers the planned IPs + the engine's requirement.
    const need = ownNeed(v);
    if(POOL_ONLY.includes(v.vlanType) || lo === Infinity){
      const n = need ? net.alloc(need) : null;
      if(n !== null){ lo = n; hi = n+need-1; }
    } else {
      const gw = Core.ipToInt(Core.gatewayIP(main.gateway)), cap = gw > lo ? gw-1 : c.lastUsable;
      while(hi-lo+1 < need && hi+1 <= cap && !before.has(hi+1)) hi++;
    }
    if(lo !== Infinity){
      v.rangeStart = Core.intToIp(lo); v.rangeEnd = Core.intToIp(hi);
      for(let n=lo;n<=hi;n++) net.taken.add(n);
    }
  }
  // Fixed IPs of rows the allocator does not place (existing components, VIP pools…).
  fixed.forEach((f,row) => { if(f.ip && !row.ipAddress) row.ipAddress = f.ip; if(f.fqdn) row.fqdn = f.fqdn; });
  if(soft) for(const u of unassigned) if(!u.row.ipAddress && !u.sameAs) u.row.ipAddress = soft.items.get(itemKey(u.row))?.ip || '';
  return {reserved, warnings, unassigned:unassigned.filter(u => !u.row.ipAddress).map(({row,name,reason,sameAs}) => ({domain:row.domain, name, reason, sameAs}))};
}

function fillFqdns({project, wlds}, rows, soft){
  for(const [kind,list] of [['appliances',rows.appliances],['vips',rows.vips],['hosts',rows.hosts]]) for(const r of list){
    if(r.fqdn || (kind === 'appliances' && !r.fqdnRequired)) continue;
    const prev = soft?.items.get(itemKey(r))?.fqdn;
    if(prev){ r.fqdn = prev; continue; }
    if(r.existing) continue;
    r.fqdn = Core.suggestFqdn(project, kind, itemName(r), r, wlds.findIndex(w => w.domainName === r.domain)+1);
  }
}

function finish(need, dom, rows, extra, lang){
  const t = translator(lang), {project, mgmt, wlds} = dom;
  return {
    need, lang, project, managementDomain:mgmt, workloadDomains:wlds, ...rows,
    reserved:[], warnings:[], unassigned:[], notes:[], changes:[], ...extra,
    msPlan:Core.buildMgmtServicesPlan(mgmt, project),
    validationMessages:Core.runValidation(project, mgmt, wlds, rows.vlans, t, rows.appliances, rows.vips, rows.hosts),
    domainSummaries:Core.buildDomainSummaries(project, mgmt, wlds, rows.vlans, rows.vips),
    components:Core.computeComponentRequirements(project, mgmt, wlds),
  };
}

// ── Public API ──────────────────────────────────────────────────
export function createPlan(need, {previous=null, lang='fr'}={}){
  const dom = buildDomains(need);
  const rows = buildRows(dom, translator(lang));
  const soft = previous && {
    vlans:new Map(previous.vlans.filter(v => v.cidr || v.vlanId).map(v => [vkey(v), v])),
    // FQDNs are only kept when they were typed: a suggestion must follow a new site code / domain.
    items:new Map([...previous.appliances, ...previous.vips, ...previous.hosts].map(r => {
      const auto = previousSuggestion(previous, r);
      return [itemKey(r), {ip:r.ipAddress, fqdn:r.fqdn && r.fqdn !== auto ? r.fqdn : ''}];
    })),
    ranges:{svcRuntime:previous.managementDomain.svcRuntimeRangeStart, vcfa:previous.managementDomain.vcfaRangeStart},
  };
  const res = allocate(dom, rows, need.addressing, soft, dom.notes);
  fillFqdns(dom, rows, soft);
  const plan = finish(need, dom, rows, {...res, notes:dom.notes}, lang);
  if(previous) plan.changes = diff(previous, plan);
  return plan;
}
function previousSuggestion(p, r){
  if(r.existing) return '';
  const kind = r.vipName !== undefined ? 'vips' : r.hostName !== undefined ? 'hosts' : 'appliances';
  return Core.suggestFqdn(p.project, kind, itemName(r), r, p.workloadDomains.findIndex(w => w.domainName === r.domain)+1);
}

// Merges a change into a plan. Workload domains are matched by name; unknown names are added.
export function updatePlan(plan, patch, {lang=plan.lang}={}){
  const need = clone(plan.need);
  const mergeDomain = (cur, p) => {
    // A new host count invalidates the stored AZ split, and vice versa.
    const base = {...cur};
    if(p.hostCount !== undefined){ if(p.az1HostCount === undefined) delete base.az1HostCount; if(p.az2HostCount === undefined) delete base.az2HostCount; }
    else if(p.az1HostCount !== undefined || p.az2HostCount !== undefined) delete base.hostCount;
    return deepMerge(base, p);
  };
  need.project = deepMerge(need.project||{}, patch.project);
  if(patch.management) need.management = mergeDomain(need.management||{}, patch.management);
  need.addressing = deepMerge(need.addressing||{}, patch.addressing);
  // Store explicit names so that removing the first domain does not rename the others.
  const wlds = (need.workloadDomains||[]).map((w,i) => ({...w, domainName:plan.workloadDomains[i].domainName}));
  const same = (w,n) => w.domainName.toLowerCase() === n.toLowerCase();
  for(const n of patch.removeWorkloadDomains||[]){
    const i = wlds.findIndex(w => same(w,n));
    if(i < 0) throw new Error(`Unknown workload domain "${n}". Existing: ${wlds.map(w=>w.domainName).join(', ')||'none'}.`);
    wlds.splice(i,1);
  }
  for(const p of patch.workloadDomains||[]){
    if(!p.domainName) throw new Error('update: each workloadDomains entry needs its domainName.');
    const i = wlds.findIndex(w => same(w,p.domainName));
    if(i < 0) wlds.push(p); else wlds[i] = mergeDomain(wlds[i], {...p, domainName:wlds[i].domainName});
  }
  need.workloadDomains = wlds;
  return createPlan(need, {previous:plan, lang});
}

function diff(a, b){
  const out = [];
  const index = p => new Map([
    ...p.vlans.map(v => [`VLAN ${v.domain} / ${v.vlanName}`, [v.vlanId&&`ID ${v.vlanId}`, v.cidr, `${v.requiredIPs} IPs`].filter(Boolean).join(', ')]),
    ...[...p.appliances, ...p.vips, ...p.hosts].map(r => [itemKey(r).replace('|',' / '), [r.ipAddress, r.fqdn].filter(Boolean).join(', ')]),
  ]);
  const x = index(a), y = index(b);
  y.forEach((v,k) => { if(!x.has(k)) out.push(`+ ${k}${v?`: ${v}`:''}`); else if(x.get(k) !== v) out.push(`~ ${k}: ${x.get(k)||'—'} → ${v||'—'}`); });
  x.forEach((v,k) => { if(!y.has(k)) out.push(`- ${k}${v?`: ${v}`:''}`); });
  return out;
}

// JSON of the website (Export tab) or of the sibling "VCF Planning & Preparation" tool. Values are kept as they are.
export function loadPlan(json, {lang='fr'}={}){
  let s = json, edits = null, report = null;
  if(Core.isPlanningPrepExport(json)){ const r = Core.planningPrepToState(json); s = r; edits = r.edits; report = r.report; }
  if(!s?.managementDomain) throw new Error('Not a VCF Network Planner or VCF Planning & Preparation JSON export.');
  const project = {...s.project}; Core.migrateFqdnProject(project);
  const need = {project, management:clone(s.managementDomain), workloadDomains:clone(s.workloadDomains||[]), addressing:{}};
  for(const d of [need.management, ...need.workloadDomains]) if(Core.isStretchedTopology(d.topologyMode)) delete d.hostCount;
  const dom = buildDomains(need), rows = buildRows(dom, translator(lang));
  const byKey = (list,key) => new Map((list||[]).map(r => [key(r), r]));
  const copy = (list, saved, key, fields) => { const m = byKey(saved,key); list.forEach(r => { const o = m.get(key(r)); if(o) fields.forEach(f => { r[f] = o[f] || r[f] || ''; }); }); };
  copy(rows.vlans, s.vlans, vkey, ['vlanId','cidr','gateway','rangeStart','rangeEnd']);
  copy(rows.appliances, s.appliances, r => r.applianceName, ['ipAddress','fqdn']);
  copy(rows.vips, s.vips, r => r.vipName, ['ipAddress','fqdn']);
  copy(rows.hosts, s.hosts, r => `${r.domain}|${r.hostName}`, ['ipAddress','fqdn']);
  if(edits) Core.applyPlanningPrepEdits(edits, rows, report, dom.wlds[0]?.domainName);
  [...rows.appliances, ...rows.vips, ...rows.hosts].forEach(r => {
    const e = Core.expandHostIP(r.ipAddress, Core.findApplianceVLAN(rows.vlans, r.domain, r.vlan)?.cidr);
    if(e.ip) r.ipAddress = e.ip;
  });
  Core.syncMgmtServicesVlanRange(rows.vlans, rows.appliances, Core.buildMgmtServicesPlan(dom.mgmt, dom.project));
  const notes = report ? [`P&P import: ${report.applied.length} fields applied, ${report.skipped.length} ignored`] : [];
  return finish(need, dom, rows, {notes}, lang);
}

// JSON accepted by the website: Export / Import tab → Import JSON.
export function toWebsiteJson(plan, version){
  const {project, managementDomain, workloadDomains, vlans, appliances, vips, hosts} = plan;
  return {meta:{...Core.exportMeta(version), exported:new Date().toISOString()}, project, managementDomain, workloadDomains, vlans, appliances, vips, hosts};
}

export function toExcel(plan, XLSX, write){
  const block = r => r.ipRangeEnd ? {...r, notes:`IP block ${r.ipAddress} – ${r.ipRangeEnd}. ${r.notes}`} : r;
  Core.doExcelExport({...plan, appliances:plan.appliances.map(block)}, {utils:XLSX.utils, writeFile:write});
}
