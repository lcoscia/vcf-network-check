// v1.34.0 — latest version by default, "Supported Import Configurations", IP counts, FQDNs by position, 9.1.1+ options.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const C = await import(new URL('../core/index.js', import.meta.url));
const { createPlan, updatePlan, toWebsiteJson } = await import(new URL('../mcp/planner.mjs', import.meta.url));
const { needShape } = await import(new URL('../mcp/schema.mjs', import.meta.url)).catch(() => ({})); // needs zod (mcp/npm install)
const MGMT='Management Domain', ADDR={supernets:['10.20.0.0/16'],vlanIdStart:1600}, DNS={projectName:'T',siteCode:'par',parentDomain:'corp.example.com'};
const plan=(need={},vcfVersion='9.1.2')=>createPlan({addressing:ADDR,...need,project:{...DNS,vcfVersion,...need.project}});
const imp=(patch={},ver)=>plan({workloadDomains:[{deployMode:'import',...patch}]},ver);
const row=(p,n,d='WLD-01')=>p.vlans.find(v=>v.domain===d&&v.vlanName===n);
const app=(p,n)=>p.appliances.find(a=>a.applianceName===n);
const has=(p,re,sev)=>p.validationMessages.some(m=>re.test(m.message)&&(!sev||m.severity===sev));
const VERSIONS=['9.0','9.1','9.1.1','9.1.2'];

function website(saved){
  const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const src=html.slice(html.indexOf('function vcfApp(){'),html.lastIndexOf('</script>'));
  const stub={getItem:k=>k==='vcf-net-planner-project'&&saved?JSON.stringify(saved):null,setItem(){},removeItem(){}};
  const a=new Function('Core','localStorage','document',`${src}; return vcfApp();`)(C,stub,{documentElement:{getAttribute:()=>'light'}});
  a.scheduleAutosave=()=>{}; a.showToast=()=>{}; return a;
}

test('version: 9.1.2 by default; a blank autosave moves to it, a filled one keeps its version', ()=>{
  assert.equal(C.LATEST_VCF_VERSION,'9.1.2'); assert.equal(C.DEFAULT_PROJECT.vcfVersion,'9.1.2');
  const restore=edit=>{ const s=website(); s.compute(); const st=JSON.parse(JSON.stringify(s.currentState())); st.project.vcfVersion='9.1.1'; edit(st); const a=website(st); assert.ok(a.restoreAutosave()); return [a.project.vcfVersion,a.restoredBanner]; };
  assert.deepEqual(restore(()=>{}),['9.1.2',false]);
  assert.deepEqual(restore(s=>{ // saved by v1.33.0: 2+2 AZ defaults, none of the new fields
    s.workloadDomains[0].az1HostCount=s.workloadDomains[0].az2HostCount=2;
    for(const k of ['vpcMode','vnaNodeCount','hcxEnabled','importEsxVersion','importVcNetwork']) delete s.workloadDomains[0][k];
    for(const k of ['aviControllerCount','logMgmtReplicaSize','vnaNodeCount','hcxEnabled']) delete s.managementDomain[k];
  }),['9.1.2',false]);
  for(const edit of [s=>{s.project.projectName='X';},s=>{s.managementDomain.hostCount=8;},s=>{s.vlans[0].vlanId='10';},s=>{s.workloadDomains=[];},s=>{s.workloadDomains[0].deployMode='import';}])
    assert.deepEqual(restore(edit),['9.1.1',true]);
  const a=website(); a.loadState({project:{vcfVersion:'9.0'},managementDomain:{}}); assert.equal(a.project.vcfVersion,'9.0'); // JSON import
});

test('import table: texts in both languages, unique keys, version filter', ()=>{
  assert.equal(new Set(C.IMPORT_CONFIGS.map(c=>c.key)).size,C.IMPORT_CONFIGS.length);
  for(const lang of ['fr','en']){
    const has=k=>assert.ok(C.translations[lang][k],`${lang} ${k}`);
    for(const c of C.IMPORT_CONFIGS){ has(`imp.${c.key}`); if(c.mode==='check') has(`val.imp.${c.key}`); }
    has('imp.versions.90'); has('val.imp.versions.90'); C.IMPORT_CATEGORIES.forEach(c=>has(`imp.cat.${c}`));
  }
  const keys=(v,w={importNsx:'new'})=>C.importConfigsFor(w,v).map(c=>c.key);
  for(const v of VERSIONS){
    assert.equal(keys(v).includes('multiVmk'),v==='9.1.2',v); assert.equal(keys(v).includes('vcOtherVlan'),v==='9.1.2',v);
    assert.equal(keys(v).includes('singleVmkPerType'),v!=='9.1.2',v);
    assert.equal(keys(v).includes('stretched2'),['9.1.1','9.1.2'].includes(v),v); assert.equal(keys(v).includes('stretched3'),['9.0','9.1'].includes(v),v);
    assert.ok(keys(v).includes('multiNicVmotion'));
  }
  assert.ok(!keys('9.1.2').includes('nsxSan')); assert.ok(keys('9.1.2',{importNsx:'existing'}).includes('nsxSan'));
  assert.equal(C.importTextKey('imp','versions','9.0'),'imp.versions.90'); assert.equal(C.importTextKey('imp','versions','9.1'),'imp.versions');
});

test('import: several VMkernels per host and vCenter on another VLAN — 9.1.2+ only, counted in the VLANs', ()=>{
  for(const v of VERSIONS){
    const k=imp({importMgmtVmkPerHost:2,importVmotionVmkPerHost:3,hostCount:4},v), n=imp({importVcNetwork:'separate'},v);
    assert.equal(has(k,/only supported from VCF 9\.1\.2/,'blocker'),v!=='9.1.2',v); assert.equal(has(n,/only supported from VCF 9\.1\.2/,'blocker'),v!=='9.1.2',v);
    assert.equal(row(k,'vMotion').requiredIPs,12); assert.equal(row(k,'ESXi Management').requiredIPs,4*2+1+4);
  }
  const s=imp({importVcNetwork:'separate',importVcLocation:'mgmt'}), m=imp({importVcLocation:'mgmt'}), mv=p=>row(p,'Management VM Network',MGMT).requiredIPs;
  assert.ok(row(s,C.IMPORT_VC_VLAN).existing); assert.equal(app(s,'vcenter-wld-01-01').vlan,C.IMPORT_VC_VLAN);
  assert.equal(mv(m)-mv(s),1); // the vCenter only; the new NSX Managers stay on the management domain
  const az=imp({topologyMode:'vsan-stretched',hostCount:4,importVmotionVmkPerHost:2});
  assert.equal(row(az,'vMotion — AZ1').requiredIPs,4);
});

test('import: NSX and ESX compatibility', ()=>{
  const shared=(vc,from,nsx,v)=>imp({importNsx:'shared',importVcVersion:vc,importSharedNsxFrom:from,importSharedNsxVersion:nsx},v);
  const ko=p=>p.validationMessages.some(m=>m.severity==='blocker'&&/shared? /.test(m.message));
  assert.ok(!ko(shared('9.1','mgmt'))); assert.ok(!ko(shared('9.0','mgmt'))); assert.ok(has(shared('9.0','mgmt'),/pinned/));
  assert.ok(ko(shared('8.0u3','mgmt'))); assert.ok(!ko(shared('8.0u3','wld','4.2'))); assert.ok(ko(shared('9.1','wld','9.0')));
  assert.ok(ko(shared('9.0','mgmt','9.0','9.0'))); assert.ok(!ko(shared('9.0','wld','9.0','9.0'))); // 9.0: only the Management Domain NSX is excluded
  assert.ok(has(imp({importVcVersion:'8.0u3'}),/4\.2\.x/,'warning')); assert.ok(!has(imp(),/does not support vCenter 8/));
  assert.ok(has(imp({importEsxVersion:'9.0'}),/skipped by the NSX/,'error')); assert.ok(!has(imp({importEsxVersion:'8.0u3'}),/skipped by the NSX/));
  assert.ok(has(imp({importVcVersion:'9.0',importEsxVersion:'9.1'}),/cannot be managed/,'blocker'));
  assert.ok(has(imp({importOverlay:'mgmt-vmk'},'9.1'),/only takes effect/,'warning')); assert.ok(!has(imp({importOverlay:'mgmt-vmk',importVcVersion:'9.0'},'9.1'),/only takes effect/));
  const s=shared('9.1','mgmt'), v=s.vips.find(x=>x.reference);
  assert.ok(v.existing&&!v.ipAddress);
  assert.ok(row(imp({importNsx:'existing',importOverlay:'dedicated-tep'}),'NSX Host TEP').existing); assert.ok(!row(imp({importOverlay:'dedicated-tep'}),'NSX Host TEP').existing);
});

test('import: two-node vSAN + witness', ()=>{
  const p=imp({importTwoNodeWitness:true,hostCount:2});
  assert.ok(row(p,'vSAN Witness Traffic — Witness Appliance').existing); assert.ok(app(p,'vsan-witness-wld-01').existing);
  assert.ok(!has(p,/two-node/,'blocker')); assert.ok(has(p,/50% or more/));
  assert.ok(has(imp({importTwoNodeWitness:true,hostCount:3}),/exactly 2 hosts/,'blocker'));
  assert.ok(!row(imp({importTwoNodeWitness:true,hostCount:2,storageType:'nfs'}),'vSAN Witness Traffic — Witness Appliance'));
});

test('required IPs cover the IPs really placed on every VLAN', ()=>{
  const all={nsxEdgeDeployed:true,aviDeployed:true,sspEnabled:true,hcxEnabled:true,vpcConnectivity:'distributed',vnaNodeCount:2,additionalServices:[{name:'Backup',applianceCount:2,requiresVIP:true,vipCount:2}]};
  const needs={default:{workloadDomains:[{}]},all:{management:all,workloadDomains:[{sspEnabled:true,hcxEnabled:true,vpcConnectivity:'distributed',vnaNodeCount:2},{vpcMode:'vlan-backed',vnaNodeCount:1},{deployMode:'import',importVcLocation:'mgmt',hcxEnabled:true}]},
    'license hub from a WLD':{workloadDomains:[{aviEnabled:true}]},'1 Avi':{management:{aviDeployed:true,aviControllerCount:1}},dedicated:{management:{...all,fleetPlacement:'dedicated-fleet-vlan'}},overlay:{management:{...all,fleetPlacement:'nsx-overlay-segment'}},
    '24 WLDs':{workloadDomains:Array.from({length:24},()=>({nsxManagerMode:'shared'}))}};
  for(const v of ['9.0','9.1','9.1.2']) for(const [k,need] of Object.entries(needs)){
    const p=plan(need,v), used=new Map(), add=(vlan,n)=>used.set(vlan,(used.get(vlan)||0)+n);
    p.reserved.forEach(r=>add(p.vlans.find(x=>x.domain===MGMT&&x.vlanName===r.vlan),r.count));
    [...p.appliances,...p.vips,...p.hosts].filter(r=>r.ipAddress).forEach(r=>add(C.findApplianceVLAN(p.vlans,r.domain,r.vlan),r.ipRangeEnd?C.rangeSize(r.ipAddress,r.ipRangeEnd):1));
    used.forEach((n,vlan)=>assert.ok(n<=vlan.requiredIPs,`${v} ${k}: ${vlan.domain}/${vlan.vlanName} ${n} > ${vlan.requiredIPs}`));
    assert.deepEqual(p.warnings,[],k);
  }
});

test('License Hub 2.0: 3 IPs, 2 contiguous, 2 FQDNs; 9.0 unchanged', ()=>{
  const p=plan({management:{aviDeployed:true}}), c=p.components.components.find(x=>x.id==='license-hub'), n=k=>C.ipToInt(app(p,k).ipAddress);
  assert.deepEqual([c.totalIps,c.totalFqdns],[3,2]); assert.equal(n('license-hub-kafka-01'),n('license-hub-pool-01')+1);
  assert.ok(app(p,'license-hub-kafka-01').fqdn&&!app(p,'license-hub-pool-01').fqdn);
  const u=updatePlan(p,{management:{hostCount:5}}); assert.equal(app(u,'license-hub-kafka-01').ipAddress,app(p,'license-hub-kafka-01').ipAddress);
  const f=createPlan({management:{aviDeployed:true},addressing:{...ADDR,minimumSubnetPrefix:24,fixedIPs:[{name:'license-hub-kafka-01',ip:C.intToIp(n('license-hub-kafka-01')+60)}]}});
  assert.equal(C.ipToInt(app(f,'license-hub-kafka-01').ipAddress),C.ipToInt(app(f,'license-hub-pool-01').ipAddress)+1); assert.ok(!has(f,/not contiguous/));
  const old=plan({management:{aviDeployed:true}},'9.0'); assert.ok(app(old,'license-hub-installer')); assert.equal(old.components.components.find(x=>x.id==='license-hub').totalIps,9);
  app(p,'license-hub-kafka-01').ipAddress='10.20.9.9';
  assert.ok(C.runValidation(p.project,p.managementDomain,[],p.vlans,k=>k,p.appliances,p.vips,p.hosts).some(m=>/not contiguous/.test(m.message)));
});

test('FQDNs of a workload domain follow its position, whatever its name', ()=>{
  const p=plan({workloadDomains:[{domainName:'PROD',nsxManagerMode:'clustered',edgeRequired:true,vpcConnectivity:'distributed',vnaNodeCount:1,hcxEnabled:true},{domainName:'WLD-09'}]});
  const f=n=>app(p,n).fqdn.split('.')[0];
  assert.equal(f('vcenter-prod-01'),'par-w01-vc01'); assert.equal(f('nsx-manager-prod-02'),'par-w01-nsx01b'); assert.equal(f('nsx-edge-prod-01'),'par-w01-en01');
  assert.equal(f('vna-prod-01'),'par-w01-vna01'); assert.equal(f('hcx-manager-prod-01'),'par-w01-hcx01'); assert.equal(f('vcenter-wld-09-01'),'par-w02-vc01');
  const names=[...p.appliances,...p.vips,...p.hosts].map(r=>r.fqdn).filter(Boolean), dup=names.filter((n,i)=>names.indexOf(n)!==i);
  assert.deepEqual(dup.filter(n=>!/flt-auto01/.test(n)),[]); // the VCF Automation FQDN is its VIP
});

test('overlay model: the Management Services range ignores the VCF Automation range of the other network', ()=>{
  const p=plan({management:{fleetPlacement:'nsx-overlay-segment',nsxEdgeDeployed:true}}), a=website();
  a.loadState(JSON.parse(JSON.stringify(toWebsiteJson(p,'0'))));
  const v=a.vlans.find(x=>x.vlanName==='VCF Management Dedicated VLAN'); v.rangeStart=v.rangeEnd=''; a.syncMsVlanRange();
  assert.ok(C.ipInCidr(v.rangeStart,v.cidr)&&C.ipInCidr(v.rangeEnd,v.cidr),`${v.rangeStart}-${v.rangeEnd} in ${v.cidr}`);
  assert.ok(a.msVlanSynced(v));
});

test('stretched vSAN sizing: warnings for new 9.1 domains only', ()=>{
  const m=(h,ha,v)=>has(plan({management:{topologyMode:'vsan-stretched',hostCount:h,nsxManagerMode:ha?'clustered':'standalone'}},v),/Broadcom sizes/,'warning');
  assert.deepEqual([m(4,false),m(6,false),m(6,true),m(8,true),m(4,true,'9.0')],[true,false,true,false,false]);
  const w=(h,x={},v)=>plan({management:{topologyMode:'vsan-stretched',hostCount:8},workloadDomains:[{topologyMode:'vsan-stretched',hostCount:h,...x}]},v);
  assert.ok(has(w(4),/Broadcom sizes/)); assert.ok(!has(w(6),/Broadcom sizes/)); assert.ok(!has(w(4,{deployMode:'import'}),/Broadcom sizes/));
  assert.ok(has(w(4,{deployMode:'import'},'9.1'),/at least 3 hosts per AZ/,'blocker')); assert.ok(!has(w(4,{deployMode:'import'}),/hosts per AZ/,'blocker'));
});

test('.local: only for containerised services', ()=>{
  const tpl=C.translations.fr['val.fqdn_local'], warn=(p,edit=()=>{})=>{ edit(p); return C.runValidation(p.project,p.managementDomain,p.workloadDomains,p.vlans,k=>C.translate(C.translations,'fr',k),p.appliances,p.vips,p.hosts).some(m=>m.message===tpl); };
  assert.ok(!warn(plan(),p=>{app(p,'vcenter-mgmt-01').fqdn='vc.corp.local';})); assert.ok(warn(plan(),p=>{app(p,'fleet-01').fqdn='fleet.corp.local';}));
  assert.ok(warn(plan({project:{parentDomain:'corp.local'}})));
});

test('new WLD as a VLAN-backed VPC, VNA, Avi and HCX options', ()=>{
  const w=(x={},v)=>plan({workloadDomains:[{vpcMode:'vlan-backed',edgeRequired:true,...x}]},v), p=w({vpcExternalIPs:40});
  const names=p.vlans.filter(v=>v.domain==='WLD-01').map(v=>v.vlanName);
  assert.ok(!names.some(n=>/TEP|Edge/.test(n)),names.join()); assert.equal(row(p,'VPC External (Distributed Transit Gateway)').requiredIPs,40);
  assert.ok(!p.appliances.some(a=>/^nsx-edge-wld/.test(a.applianceName)));
  assert.ok(has(w({},'9.1'),/requires VCF 9\.1\.1/,'blocker')); assert.ok(!has(p,/requires VCF 9\.1\.1/));
  assert.ok(has(w({vksEnabled:true}),/Virtual Network Appliance cluster/,'error')); assert.ok(!has(w({vksEnabled:true,vnaNodeCount:2}),/Virtual Network Appliance cluster/,'error'));
  assert.ok(!plan({workloadDomains:[{vnaNodeCount:2}]}).appliances.some(a=>/^vna-/.test(a.applianceName))); // centralized: none
  assert.equal(plan({management:{aviDeployed:true,aviControllerCount:1}}).appliances.filter(a=>/^avi-controller/.test(a.applianceName)).length,1);
  assert.equal(plan({management:{hcxEnabled:true}}).components.components.find(c=>c.id==='hcx-manager').totalIps,1);
});

test('MCP schema: every form field has an entry', {skip:!needShape&&'npm install in mcp/'}, ()=>{
  const keys=s=>Object.keys((s.unwrap?.()??s).shape), internal=['fleetMode','edgeUplinksDedicated','svcRuntimeRangeStart','svcRuntimeRangeEnd','vcfaRangeStart','vcfaRangeEnd','id','serviceNetworksRequired'];
  const wld=needShape.workloadDomains.unwrap(); 
  assert.deepEqual(Object.keys(C.DEFAULT_MGMT).filter(k=>!internal.includes(k)&&!keys(needShape.management).includes(k)),[]);
  assert.deepEqual(Object.keys(C.defaultWorkloadDomain(1)).filter(k=>!internal.includes(k)&&!keys(wld.element).includes(k)),[]);
});
