// Node.js 24 · Run from the project root after starting a local compatible model.
// Only synthetic inputs are sent. The regular service runs in a fresh directory.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// The test site is local. The result records whether the bilingual wording came from the model or the local checks.
const base = 'http://127.0.0.1:18440/v1';
const model = 'Qwen3-4B-Instruct-2507-Q4_K_M';
const input = '外国朋友住在我家，他自己没去派出所。我已经帮他网上办过住宿登记了，还要核实什么？';
const correction = '更正一下，他其实住在酒店，前台已经为他办理了住宿登记。现在应该向谁确认登记信息？';
const models = await (await fetch(base + '/models')).json();
assert(models.data.some(m => m.id === model), 'Expected local model was not advertised');
const cwd = await mkdtemp(join(tmpdir(), 'tongshi-evidence-'));
let site;
let closed;
try {
  for (const file of ['server/agent.mjs', 'server/citations.mjs', 'server/field.mjs',
    'server/static.mjs', 'src/data/statutes.json']) {
    const target = join(cwd, file);
    await mkdir(dirname(target), {recursive:true});
    await copyFile(file, target);
  }
  site = spawn(process.execPath, ['server/agent.mjs'], {
    cwd, windowsHide:true, stdio:['ignore','pipe','pipe'],
    env: {SystemRoot:process.env.SystemRoot || '', PATH:process.env.PATH,
      AGENT_HOST:'127.0.0.1', AGENT_PORT:'0', LLM_MODEL:model,
      LLM_BASE:base, LLM_API_KEY:randomUUID(), DEMO_ACCOUNT_BADGE:'001984'}
  });
  closed = once(site, 'close');
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Service startup timeout')), 10000);
    site.stdout.on('data', b => {
      const match = String(b).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    site.once('exit', () => { clearTimeout(timer); reject(Error('Service exited')); });
  });
  const json = {'Content-Type':'application/json'};
  const login = await fetch(url + '/api/login', {method:'POST',headers:json,
    body:JSON.stringify({badge:'001984',password:'tongshi'})});
  const { token } = await login.json();
  assert(token);
  async function turn(route, body) {
    const startedAt = new Date().toISOString();
    const t = performance.now();
    const res = await fetch(url + route, {method:'POST', headers:{...json,
      Authorization:'Bearer ' + token},body:JSON.stringify(body),signal:AbortSignal.timeout(85000)});
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-type'),/text\/event-stream/);
    const events = [];
    const decoder = new TextDecoder();
    let rest = '';
    for await (const bytes of res.body) {
      rest += decoder.decode(bytes, {stream:true});
      const lines = rest.split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) if (line.startsWith('data: {')) {
        const e = JSON.parse(line.slice(6));
        events.push({ms:Math.round(performance.now()-t), ...e});
      }
    }
    const get = type => events.find(e=>e.type===type);
    const answer = (get('result') || get('chat'))?.data;
    const report = {startedAt, route, http:res.status, input:body.input || body.history.at(-1).content,
      firstField:get('field')?.field?.question, articles:get('tool')?.articles?.map(a=>a.id),
      steps:events.filter(e=>e.type==='step').map(e=>e.name),
      ms:{field:get('field')?.ms, tool:get('tool')?.ms, firstPreview:get('delta')?.ms,
        done:get('done')?.ms}, deltaEvents:events.filter(e=>e.type==='delta').length,
      sequence:events.map(e=>e.type).filter((s,i,a)=>a[i-1]!==s), answer,
      verify:events.filter(e=>e.type==='verify').map(e=>e.unmatched), mock:get('done')?.mock};
    if (!answer || report.mock !== false) console.error(JSON.stringify(report));
    assert(answer && report.mock===false && !get('incomplete') && !get('error'));
    return report;
  }
  const first = await turn('/api/analyse',{input});
  assert(first.articles.includes('crj-39') && first.answer.scriptZh && first.answer.scriptEn);
  const trace = {model, temperature:0.2, maxTokens:1024, node:process.version, rounds:[first]};
  console.error('First result OK',first.ms);
  const next = await turn('/api/chat',{original:input, title:first.answer.title,
    provisionIds:first.articles,history:[{role:'user',content:input},
      {role:'assistant',content:first.answer.judgement},{role:'user',content:correction}]});
  trace.rounds.push(next);
  for (const round of trace.rounds) {
    assert.equal(round.answer.evidenceStatus, 'unverified');
    assert.ok(['local','model'].includes(round.answer.wordingSource));
    assert.doesNotMatch(JSON.stringify(round.answer), /已生效|无需补办|登记信息有效|无违法风险|registration is valid/iu);
  }
  assert.match(next.answer.scriptZh, /前台/);
  console.log(JSON.stringify(trace,null,2));
} finally {
  if (site?.exitCode===null) site.kill();
  if (closed) await closed;
  await rm(cwd,{recursive:true,force:true,maxRetries:3});
}
