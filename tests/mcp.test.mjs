// MCP planner (mcp/planner.mjs): address allocation on top of the engine. Needs no npm install.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const C = await import(new URL('../core/index.js', import.meta.url));
const { createPlan, updatePlan, loadPlan, toWebsiteJson } = await import(new URL('../mcp/planner.mjs', import.meta.url));
const { render } = await import(new URL('../mcp/render.mjs', import.meta.url));
const { missingQuestions, renderQuestions, QUESTION_IDS } = await import(new URL('../mcp/questions.mjs', import.meta.url));

const ADDR = {supernets:['10.20.0.0/16'], vlanIdStart:1600};
const DNS = {projectName:'T', siteCode:'par', parentDomain:'corp.example.com'};
const items = p => [...p.appliances, ...p.vips, ...p.hosts];
const ip = (p,n) => items(p).find(r => (r.applianceName??r.vipName??r.hostName) === n).ipAddress;
const vlan = (p,n,d='Management Domain') => p.vlans.find(v => v.domain === d && v.vlanName === n);

// The real website object (index.html), with the browser stubbed.
function website(){
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const src = html.slice(html.indexOf('function vcfApp(){'), html.lastIndexOf('</script>'));
  const stub = {getItem:()=>null, setItem(){}, removeItem(){}};
  const app = new Function('Core','localStorage','document', `${src}; return vcfApp();`)(C, stub, {documentElement:{getAttribute:()=>'light'}});
  app.scheduleAutosave = () => {}; app.showToast = () => {};
  return app;
}

function checkPlan(p, label){
  const bad = p.validationMessages.filter(m => m.category === 'vlan' && ['blocker','warning'].includes(m.severity));
  assert.deepEqual(bad.map(m => m.message), [], label);
  assert.deepEqual(p.warnings, [], label);
  const seen = new Map(), claim = (a,b,who) => { for(let n=C.ipToInt(a); n<=C.ipToInt(b||a); n++){ assert.ok(!seen.has(n), `${label}: ${C.intToIp(n)} used by ${who} and ${seen.get(n)}`); seen.set(n,who); } };
  p.reserved.forEach(r => claim(r.start, r.end, r.label));
  items(p).forEach(r => r.ipAddress && claim(r.ipAddress, r.ipRangeEnd, r.applianceName||r.vipName||r.hostName));
  // Pool ranges (vMotion, TEP…) of different rows never overlap, shared VLANs included.
  const rs = p.vlans.filter(v => v.rangeStart);
  rs.forEach((a,i) => rs.slice(i+1).forEach(b => assert.ok(!C.rangesOverlap(a.rangeStart,a.rangeEnd,b.rangeStart,b.rangeEnd), `${label}: ${a.domain}/${a.vlanName} × ${b.domain}/${b.vlanName}`)));
  p.vlans.filter(v => !v.existing).forEach(v => { assert.ok(v.cidr && v.gateway && v.rangeStart, `${label}: ${v.vlanName}`); assert.ok(C.rangeSize(v.rangeStart,v.rangeEnd) >= v.requiredIPs, `${label}: range of ${v.vlanName}`); });
  items(p).filter(r => !r.ipAddress && r.staticIPRequired !== false).forEach(r => assert.ok(p.unassigned.some(u => u.name === (r.applianceName??r.vipName??r.hostName)), `${label}: ${r.applianceName||r.vipName||r.hostName} has no IP and no reason`));
}

const CASES = {
  default:{},
  '9.0':{project:{vcfVersion:'9.0'}, workloadDomains:[{}]},
  'vSAN stretched':{management:{topologyMode:'vsan-stretched', hostCount:8}, workloadDomains:[{topologyMode:'vsan-stretched', hostCount:6}]},
  vMSC:{management:{topologyMode:'stretched', storageType:'vmfs', hostCount:8}},
  'dedicated VLAN':{management:{fleetPlacement:'dedicated-fleet-vlan'}, workloadDomains:[{}]},
  overlay:{management:{fleetPlacement:'nsx-overlay-segment', nsxEdgeDeployed:true}},
  everything:{management:{nsxEdgeDeployed:true, aviDeployed:true, vksEnabled:true, vksLBType:'avi', sspEnabled:true, vpcConnectivity:'distributed', realtimeMetricsEnabled:true, svcRuntimeReserve30:true, additionalServices:[{name:'Backup', applianceCount:2, requiresVIP:true, vipCount:1}]},
    workloadDomains:[{nsxManagerMode:'clustered', edgeRequired:true, vksEnabled:true, vksLBType:'avi', aviEnabled:true, sspEnabled:true}]},
  'shared VLANs':{workloadDomains:[{dedicatedVLANs:false, hostCount:4},{dedicatedVLANs:false, hostCount:12}]},
  '12 WLDs':{workloadDomains:Array.from({length:12}, () => ({nsxManagerMode:'clustered'}))},
  import:{workloadDomains:[{deployMode:'import', importVcLocation:'mgmt'}]},
};
for(const [label,need] of Object.entries(CASES)) test(`allocation: ${label}`, () => {
  checkPlan(createPlan({project:DNS, addressing:ADDR, ...need, ...(need.project?{project:{...DNS,...need.project}}:{})}), label);
});

for(const [label,need] of Object.entries(CASES)) test(`JSON opens unchanged in the website: ${label}`, () => {
  const p = createPlan({addressing:ADDR, ...need, project:{...DNS,...need.project}});
  const app = website();
  app.loadState(JSON.parse(JSON.stringify(toWebsiteJson(p,'0'))));
  const pick = (l,f) => l.map(r => f.map(k => r[k]));
  for(const [k,f] of [['vlans',['domain','vlanName','vlanId','cidr','gateway','rangeStart','rangeEnd','requiredIPs']],['appliances',['applianceName','ipAddress','fqdn']],['vips',['vipName','ipAddress','fqdn']],['hosts',['hostName','ipAddress','fqdn']]])
    assert.deepEqual(pick(app[k],f), pick(p[k],f), k);
  assert.deepEqual(app.validationMessages.map(m => m.message), p.validationMessages.map(m => m.message));
  // …and back.
  const back = loadPlan(JSON.parse(JSON.stringify(app.currentState())));
  assert.deepEqual(pick(back.vlans,['vlanName','cidr','rangeStart']), pick(p.vlans,['vlanName','cidr','rangeStart']));
  assert.deepEqual(items(back).map(r => r.ipAddress), items(p).map(r => r.ipAddress));
});

test('without address space: sizes only, nothing invented', () => {
  const p = createPlan({});
  assert.ok(p.vlans.every(v => !v.cidr && !v.vlanId && v.recommendedCIDR));
  assert.ok(items(p).every(r => !r.ipAddress && !r.fqdn));
  assert.ok(p.notes.some(n => /No supernet/.test(n)) && p.notes.some(n => /hostCount=4/.test(n)));
});
test('subnet covers the IPs really placed, not only the engine figure', () => {
  const p = createPlan({workloadDomains:Array.from({length:24}, () => ({nsxManagerMode:'shared'})), addressing:ADDR});
  checkPlan(p, '24 vCenters');
});
test('overrides, reserved subnets and minimum mask', () => {
  const p = createPlan({addressing:{...ADDR, minimumSubnetPrefix:24, reservedSubnets:['10.20.0.0/24'], gatewayPosition:'last',
    vlans:[{vlanName:'vMotion', cidr:'10.20.1.0/24', vlanId:1601}], fixedIPs:[{name:'sddc-manager-01', ip:'10.20.2.99'}]}});
  assert.equal(vlan(p,'vMotion').cidr, '10.20.1.0/24');
  assert.equal(vlan(p,'ESXi Management').cidr, '10.20.2.0/24');
  assert.equal(vlan(p,'ESXi Management').gateway, '10.20.2.254');
  assert.equal(p.vlans.filter(v => v.vlanId === '1601').length, 1);
  assert.equal(ip(p,'sddc-manager-01'), '10.20.2.99');
  assert.equal(p.warnings.length, 1); // that IP belongs to another VLAN: kept, but reported
});
test('update keeps the addresses already given and lists the changes', () => {
  const a = createPlan({project:DNS, workloadDomains:[{},{}], addressing:{...ADDR, minimumSubnetPrefix:24}});
  const b = updatePlan(a, {management:{hostCount:6, nsxEdgeDeployed:true}});
  checkPlan(b, 'update');
  for(const r of items(a)) assert.equal(ip(b, r.applianceName??r.vipName??r.hostName), r.ipAddress);
  a.vlans.forEach(v => assert.equal(vlan(b,v.vlanName,v.domain).cidr, v.cidr));
  assert.ok(b.changes.some(c => /^\+ .*host AZ1 #5/.test(c)));
  const c = updatePlan(b, {removeWorkloadDomains:['wld-01'], project:{siteCode:'lyo'}});
  assert.deepEqual(c.workloadDomains.map(w => w.domainName), ['WLD-02']);
  assert.ok(c.appliances.every(x => !/^par/.test(x.fqdn)));
  const d = updatePlan(a, {management:{topologyMode:'vsan-stretched', hostCount:8}});
  checkPlan(d, 'to stretched'); assert.equal(d.hosts.filter(h => h.az === 'AZ2').length, 4);
});
test('stretched: adding hosts moves no existing host; single-site → stretched keeps AZ1', () => {
  const host = (p,az,i) => p.hosts.find(h => (h.az||'AZ1') === az && h.azIndex === i).ipAddress;
  const s = createPlan({management:{hostCount:4}, addressing:{...ADDR, minimumSubnetPrefix:24}});
  const a = updatePlan(s, {management:{topologyMode:'vsan-stretched', hostCount:8}}), b = updatePlan(a, {management:{hostCount:12}});
  for(const i of [1,2,3,4]){ assert.equal(host(a,'AZ1',i), host(s,'AZ1',i)); for(const az of ['AZ1','AZ2']) assert.equal(host(b,az,i), host(a,az,i)); }
  assert.equal(vlan(a,'vMotion — AZ1').cidr, vlan(s,'vMotion').cidr);
  checkPlan(b, 'stretched growth');
  assert.ok(!b.notes.some(n => /renumbered/.test(n)));
});
test('growth that no longer fits renumbers instead of failing', () => {
  const a = createPlan({addressing:ADDR}), b = updatePlan(a, {management:{hostCount:40, svcRuntimeReserve30:true, logMgmtExtraReplicas:20}});
  checkPlan(b, 'growth');
});
test('clear errors', () => {
  assert.throws(() => createPlan({addressing:{supernets:['10.0.0.0/27']}}), /too small/);
  assert.throws(() => createPlan({management:{topologyMode:'vsan-stretched', hostCount:7}}), /split/);
  assert.throws(() => createPlan({addressing:{...ADDR, vlans:[{vlanName:'nope'}]}}), /Available/);
  assert.throws(() => createPlan({workloadDomains:[{domainName:'A'},{domainName:'a'}]}), /twice/);
  assert.throws(() => loadPlan({foo:1}), /Not a VCF/);
});
test('markdown rendering escapes cells', () => {
  const p = createPlan({workloadDomains:[{domainName:'A|B'}], addressing:ADDR});
  assert.ok(render(p).includes('A\\|B'));
});

const ids = (need,o) => missingQuestions(need,o).map(q => q.id);
const FULL_MGMT = {hostCount:4, storageType:'vmfs', topologyMode:'single-site', nsxManagerMode:'clustered', nsxEdgeDeployed:false, fleetPlacement:'shared-mgmt-vlan', svcRuntimeReserve30:true,
  vcfOperations:{mode:'enterprise'}, vcfAutomation:{enabled:false}, vcfOperationsForLogs:{enabled:false}, vcfOperationsForNetworks:{enabled:false}};
const FULL = {project:{...DNS, subnetBufferPercent:20}, addressing:ADDR, management:FULL_MGMT, workloadDomains:[]};
test('questions: everything missing is asked, a complete need asks nothing', () => {
  assert.deepEqual(ids({}), ['addressing','naming','buffer','mgmtHosts','mgmtNsx','mgmtComponents','mgmtServicesNetwork','workloadDomains']);
  assert.deepEqual(ids(FULL), []);
  assert.deepEqual(ids({}, {useDefaultsFor:QUESTION_IDS}), []);
  assert.deepEqual(ids({...FULL, addressing:{supernets:['10.0.0.0/16']}}), ['addressing']);
});
test('questions: only what was left out, with the engine default', () => {
  const [q] = missingQuestions({...FULL, management:{...FULL_MGMT, nsxManagerMode:undefined}});
  assert.deepEqual([q.id, q.fields], ['mgmtNsx', [{path:'management.nsxManagerMode', default:C.DEFAULT_MGMT.nsxManagerMode}]]);
  assert.deepEqual(ids({...FULL, management:{...FULL_MGMT, hostCount:undefined, az1HostCount:4, az2HostCount:4}}), []);
});
test('questions: 15 identical imports are asked once', () => {
  const w = {deployMode:'import', importNsx:'new', nsxManagerMode:'standalone'};
  const qs = missingQuestions({...FULL, workloadDomains:Array.from({length:15}, () => w)});
  assert.deepEqual(qs.map(q => q.id), ['wldHosts','wldImport','importChecklist']);
  assert.ok(qs.every(q => q.domains.length === 15 && q.domains[14] === 'WLD-15'));
  const text = renderQuestions(qs);
  assert.ok(text.includes('importChecklist.noElm') && !/undefined|imp\./.test(text));
  // A line answered "no" is answered: it stays an error in the plan but is not asked again.
  const done = Object.fromEntries(qs[2].checks.map(c => [c.key, false]));
  assert.ok(!ids({...FULL, workloadDomains:[{...w, importChecklist:done}]}).includes('importChecklist'));
});
test('questions: domains to deploy, and shared NSX', () => {
  assert.deepEqual(ids({...FULL, workloadDomains:[{}]}), ['wldHosts','wldNsx','wldServices']);
  assert.ok(!ids({...FULL, workloadDomains:[{deployMode:'import', nsxManagerMode:'shared'}]}).includes('wldNsx'));
});
