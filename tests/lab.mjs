import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {existsSync,mkdtempSync,readdirSync,realpathSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
test('isolated lab ignores inherited configuration, runs local retrieval, rejects outside services, cleans up',async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'tongshi-check-')));
  const lab=spawn(process.execPath,['scripts/local-lab.mjs','--ephemeral'],{cwd:root,windowsHide:true,env:{...process.env,
    TONGSHI_SPEECH_LAB:'',AGENT_HOST:'0.0.0.0',AGENT_PORT:'1',LLM_API_KEY:'local-placeholder',VITE_LLM_KEY:'dummy',
    LLM_BASE:'http://127.0.0.1:1',LAW_API_KEY:'placeholder',TMPDIR:dir,TEMP:dir,TMP:dir}});
  let output='';lab.stderr.on('data',data=>{output+=data});
  const closed=once(lab,'close');
  t.after(async()=>{
    const timer=setTimeout(()=>lab.kill(),5000);
    if(lab.exitCode===null && !lab.stdin.destroyed)lab.stdin.end('stop\n');
    const [code]=await closed;clearTimeout(timer);assert.equal(code,0,output);
    assert.deepEqual(readdirSync(dir),[]);rmdirSync(dir);
  });
  const site=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('lab timeout '+output)),10000);
    lab.stdout.on('data',b=>{output+=b;const hit=/http:\/\/127\.0\.0\.1:\d+/.exec(output);if(hit){clearTimeout(timer);resolve(hit[0])}});
    lab.once('exit',()=>{clearTimeout(timer);reject(Error(output))});
  });
  const folder=join(dir,readdirSync(dir).find(n=>n.startsWith('tongshi-lab-')));
  assert.ok(!existsSync(join(folder,'.env.local')) && !existsSync(join(folder,'server/data')));
  const home=await fetch(site);assert.equal(home.status,200);assert.match(home.headers.get('content-security-policy'),/connect-src 'self'/);
  assert.equal((await fetch(site+'/sw.js')).status,200);
  assert.deepEqual(await (await fetch(site+'/api/health')).json(),{ok:true,lab:true,voice:false});
  let token='';
  const send=(route,body,method='POST')=>fetch(site+'/api/'+route,{method,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:body?JSON.stringify(body):undefined});
  const resp=await send('login',{badge:'001984',password:'tongshi'});assert.equal(resp.status,200);
  token=(await resp.json()).token;assert.ok(token);assert.ok(existsSync(join(folder,'data/sessions.json')));
  const agent=await (await send('agent',null,'GET')).json();assert.equal(agent.active.configured,false);assert.equal(agent.active.hasKey,false);
  const {events}=await (await send('analyse?stream=0',{input:'住在朋友家，没去派出所，但是朋友已经代办了住宿登记'})).json();
  assert.equal(events[0].field.topic,'住宿');assert.match(events[0].field.question,/地址/);
  assert.equal(events.find(e=>e.type==='tool').articles[0].id,'crj-39');assert.equal(events.at(-1).mock,true);
  for(const target of ['register','password/request','feedback','agent','agent/test','agent/reset','agent/key','translate','tts','account/delete']){
    const r=await send(target,{});assert.equal(r.status,403,target);assert.match((await r.json()).message,/本机测试站/);
  }
  assert.equal((await send('asr',{})).status,503);
  assert.equal((await send('logout',{})).status,200);
});
