#!/usr/bin/env node
// MCP server (stdio) for the VCF Network Planner. Runs locally: nothing is sent to the website or anywhere else.
// stdout carries the protocol — log to stderr only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import XLSX from 'xlsx';
import { createPlan, updatePlan, loadPlan, toWebsiteJson, toExcel } from './planner.mjs';
import { render, SECTIONS } from './render.mjs';
import { needShape, lang } from './schema.mjs';
import { missingQuestions, renderQuestions, QUESTION_IDS } from './questions.mjs';

const WEBSITE = 'https://vcfplanner.lcoscia.fr/';
const MAX_CHARS = 60000; // about what MCP clients accept in one tool result
const appVersion = /\?v=([\d.]+)/.exec(fs.readFileSync(new URL('../core/index.js', import.meta.url), 'utf8'))[1];

const plans = new Map();
let seq = 0;
const store = (plan, id = `plan-${++seq}`) => { plans.set(id, plan); return id; };
const get = id => {
  if(!plans.has(id)) throw new Error(`Unknown planId "${id}". Known: ${[...plans.keys()].join(', ')||'none'}. Plans live as long as this server: reload an exported JSON with load_plan, or create the plan again.`);
  return plans.get(id);
};
function reply(id, sections){
  const plan = get(id), head = `# ${plan.project.projectName||'VCF network plan'} — VCF ${plan.project.vcfVersion}\nplanId: \`${id}\``;
  let text = `${head}\n\n${render(plan, sections)}`;
  if(text.length > MAX_CHARS && !sections) text = `${head}\n\nLarge plan: appliances and hosts are left out here, read them with get_plan.\n\n${render(plan, SECTIONS.filter(s => !['appliances','hosts','components'].includes(s)))}`;
  return {content:[{type:'text', text}]};
}

const server = new McpServer({name:'vcf-net-planner', version:appVersion}, {instructions:
`VCF 9.x network planning (Broadcom design rules), same engine as ${WEBSITE}.
Turn the user's description into a create_plan call, then refine with update_plan and deliver with export_plan.
- Pass only what the user said. While structuring choices are missing, create_plan returns questions instead of a plan: ask the user all of them, wait for the answers, then call it again with the complete need.
- Never answer these questions yourself. useDefaultsFor is only for the questions the user chose to leave to the default or cannot answer yet.
- Address space, VLAN IDs, site code and DNS domain cannot be guessed. What still takes a default is listed under "Assumptions": repeat the ones that matter.
- Report every blocker and warning of the Validation section. Never correct computed figures by hand: change the need instead.`});

server.registerTool('create_plan', {
  title:'Create a VCF network plan',
  description:'Computes VLANs, subnets, IPs, VIPs, reserved ranges, FQDNs, ESXi hosts and design validation for a VCF 9.x deployment. With addressing.supernets it assigns real CIDRs and IPs; without, it gives the required IP counts and minimum masks. Returns a planId — or, while structuring choices are missing, no plan but the questions to ask the user first.',
  inputSchema:{...needShape, lang, useDefaultsFor:z.array(z.enum(QUESTION_IDS)).optional()
    .describe('Ids of the returned questions that the user explicitly left to the default or cannot answer yet. Never fill it on your own initiative')}, annotations:{readOnlyHint:true, openWorldHint:false},
}, ({lang, useDefaultsFor, ...need}) => {
  const questions = missingQuestions(need, {useDefaultsFor, lang});
  if(questions.length) return {content:[{type:'text', text:renderQuestions(questions, lang)}]};
  return reply(store(createPlan(need, {lang})));
});

server.registerTool('update_plan', {
  title:'Change a plan',
  description:'Applies a change to a plan and returns the differences. Send only the changed fields. Workload domains are matched by domainName and added when unknown; arrays (vlans, fixedIPs, supernets, additionalServices…) are replaced as a whole. Subnets, VLAN IDs and IPs already assigned are kept while they still fit.',
  inputSchema:{planId:z.string(), ...needShape, removeWorkloadDomains:z.array(z.string()).optional(), lang,
    sections:z.array(z.enum(SECTIONS)).optional().describe('Default: summary (with the changes), import, vlans, reserved, validation')},
  annotations:{readOnlyHint:false, destructiveHint:false, openWorldHint:false},
}, ({planId, sections, lang, ...patch}) => {
  store(updatePlan(get(planId), patch, {lang}), planId);
  return reply(planId, sections ?? ['summary','import','vlans','reserved','validation']);
});

server.registerTool('get_plan', {
  title:'Read a plan',
  description:'Returns some or all sections of an existing plan.',
  inputSchema:{planId:z.string(), sections:z.array(z.enum(SECTIONS)).optional().describe('Default: all')},
  annotations:{readOnlyHint:true, openWorldHint:false},
}, ({planId, sections}) => reply(planId, sections));

server.registerTool('load_plan', {
  title:'Load an existing project',
  description:'Loads a JSON exported by the website (Export / Import tab), by export_plan, or by VCF Planning & Preparation. Its addresses are kept.',
  inputSchema:{path:z.string().describe('Absolute path of the .json file'), lang}, annotations:{readOnlyHint:true, openWorldHint:false},
}, ({path:file, lang}) => {
  let json;
  try{ json = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch(e){ throw new Error(`Cannot read ${file}: ${e.code || 'invalid JSON'}`); }
  return reply(store(loadPlan(json, {lang})));
});

server.registerTool('export_plan', {
  title:'Export a plan to files',
  description:`Writes the plan to disk. json = opens in ${WEBSITE} (Export / Import tab, Import JSON); xlsx = same workbook as the website; md = readable document. Existing files are never overwritten.`,
  inputSchema:{planId:z.string(), formats:z.array(z.enum(['json','xlsx','md'])).min(1).default(['json','xlsx']),
    directory:z.string().optional().describe('Absolute path of an existing folder. Default: Downloads')},
  annotations:{readOnlyHint:false, destructiveHint:false, openWorldHint:false},
}, ({planId, formats, directory}) => {
  const plan = get(planId);
  const dir = directory || process.env.VCF_PLANNER_EXPORT_DIR || path.join(os.homedir(), 'Downloads');
  if(!path.isAbsolute(dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`"${dir}" is not an existing folder (absolute path expected).`);
  const slug = (plan.project.projectName||'plan').normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-zA-Z0-9-]+/g,'_').replace(/^_+|_+$/g,'').slice(0,60) || 'plan';
  const base = `VCF_${slug}_${new Date().toISOString().slice(0,10)}`;
  let name = base;
  for(let i=2; formats.some(f => fs.existsSync(path.join(dir, `${name}.${f}`))); i++) name = `${base}_${i}`;
  const written = [...new Set(formats)].map(f => {
    const file = path.join(dir, `${name}.${f}`);
    let data;
    if(f === 'json') data = JSON.stringify(toWebsiteJson(plan, appVersion), null, 2);
    else if(f === 'md') data = `# ${plan.project.projectName||'VCF network plan'} — VCF ${plan.project.vcfVersion}\n\n${render(plan)}\n`;
    else toExcel(plan, XLSX, wb => { data = XLSX.write(wb, {type:'buffer', bookType:'xlsx'}); });
    fs.writeFileSync(file, data, {flag:'wx'});
    return file;
  });
  return {content:[{type:'text', text:`Written:\n${written.map(f => `- ${f}`).join('\n')}${formats.includes('json')?`\n\nTo open the plan in the website: ${WEBSITE} → Export / Import → Import JSON.`:''}`}]};
});

await server.connect(new StdioServerTransport());
