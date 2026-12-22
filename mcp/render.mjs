// Markdown rendering of a plan (planner.mjs) for the MCP tool results and the .md export.
import { importConfigsFor, importTextKey, isImportWld, translate, translations } from '../core/index.js';

export const SECTIONS = ['summary','import','vlans','reserved','appliances','vips','hosts','components','validation'];

const esc = v => String(v ?? '').replace(/\|/g,'\\|').replace(/\s*\n\s*/g,' ');
function table(head, rows){
  return [`| ${head.join(' | ')} |`, `|${head.map(()=>'---').join('|')}|`, ...rows.map(r => `| ${r.map(esc).join(' | ')} |`)].join('\n');
}
const range = (a,b) => a ? (b && b !== a ? `${a} – ${b}` : a) : '';

const RENDER = {
  summary:p => ['## Summary', table(['Domain','Hosts','VLANs','IPs required','VIPs','Services'],
      p.domainSummaries.map(s => [s.domain, s.azHostCounts ? `${s.hostCount} (${s.azHostCounts.join('+')})` : s.hostCount, s.vlanCount, s.totalIPCount, s.vipCount, s.enabledServices.join(', ')])),
    ...(p.notes.length ? ['**Assumptions — tell the user:**\n'+p.notes.map(n => `- ${n}`).join('\n')] : []),
    ...(p.warnings.length ? ['**Allocation warnings:**\n'+p.warnings.map(n => `- ${n}`).join('\n')] : []),
    ...(p.changes.length ? ['**Changes (+ added, ~ modified, - removed):**\n'+p.changes.map(n => `- \`${n}\``).join('\n')] : [])],
  import:p => p.workloadDomains.filter(isImportWld).flatMap(w => {
    const t = (k,v) => translate(translations, p.lang === 'en' ? 'en' : 'fr', k, v), ver = p.project.vcfVersion;
    const status = c => c.mode === 'auto' ? t('imp.auto') : c.mode === 'info' ? '' : w.importChecklist?.[c.key] ? `✓ ${t(c.ok ? 'imp.verified_ok' : 'imp.verified_ko')}` : `**? \`${c.key}\`**`;
    return [`## ${w.domainName}: ${t('imp.title')} — VCF ${ver}`, 'Ask the user about each line marked **?**, then record the answers with importChecklist.',
      table(['Category','','Configuration','Status'], importConfigsFor(w, ver).map(c => [t(`imp.cat.${c.cat}`), t(c.ok ? 'imp.supported' : 'imp.unsupported'), t(importTextKey('imp', c.key, ver)), status(c)]))];
  }),
  vlans:p => ['## VLANs', table(['Domain','VLAN','ID','CIDR','Gateway','Range','IPs required','Min. mask','MTU','Notes'],
    p.vlans.map(v => [v.domain, v.vlanName, v.vlanId, v.cidr, v.gateway, range(v.rangeStart,v.rangeEnd), v.requiredIPs, v.recommendedCIDR, v.recommendedMTU,
      [v.existing&&'existing', v.scope==='shared'&&'shared', v.stretchedL2&&'L2 stretched AZ1/AZ2', v.vlanType==='overlay'&&'NSX segment, no VLAN ID'].filter(Boolean).join(', ')]))],
  reserved:p => p.reserved.length ? ['## Reserved IP ranges (no appliance or VIP inside)', table(['Range','VLAN','Start','End','IPs'], p.reserved.map(r => [r.label, r.vlan, r.start, r.end, r.count]))] : [],
  appliances:p => ['## Appliances', table(['Domain','Name','Type','VLAN','IP','FQDN'],
    p.appliances.map(a => [a.domain, a.applianceName, a.applianceType, a.vlan, range(a.ipAddress,a.ipRangeEnd), a.fqdn]))],
  vips:p => ['## VIPs', table(['Domain','VIP','VLAN','IP','FQDN'], p.vips.map(v => {
    const u = p.unassigned.find(x => x.domain === v.domain && x.name === v.vipName);
    const ip = v.ipAddress || (u?.sameAs ? `${p.appliances.find(a => a.applianceName === u.sameAs)?.ipAddress||''} (same as ${u.sameAs})` : u?.reason ? `— (${u.reason})` : '');
    return [v.domain, v.vipName, v.vlan, ip, v.fqdn];
  }))],
  hosts:p => ['## ESXi hosts (vmk0)', table(['Domain','AZ','Host','VLAN','IP','FQDN'], p.hosts.map(h => [h.domain, h.az, h.hostName, h.vlan, h.ipAddress, h.fqdn]))],
  components:p => ['## VCF components', table(['Component','Units','IPs','FQDNs'], p.components.components.filter(c => c.present).map(c => [c.label, c.units, c.totalIps, c.totalFqdns])),
    `Total: ${p.components.totalIps} IPs, ${p.components.totalFqdns} FQDNs (components only; VMkernel and pool VLANs are in the VLAN table).`],
  validation:p => {
    const order = ['blocker','error','warning','info'];
    const real = p.validationMessages.filter(m => !m.advisory).sort((a,b) => order.indexOf(a.severity)-order.indexOf(b.severity));
    const fyi = p.validationMessages.filter(m => m.advisory);
    return ['## Validation', real.length ? table(['Severity','Domain','Message','Resolution'], real.map(m => [m.severity.toUpperCase(), m.domain, m.message, m.resolution])) : 'Nothing to fix.',
      ...(fyi.length ? ['**For information (nothing to fix):**\n'+fyi.map(m => `- ${m.domain}: ${m.message}`).join('\n')] : [])];
  },
};

export function render(plan, sections = SECTIONS){
  return sections.flatMap(s => RENDER[s](plan)).join('\n\n');
}
