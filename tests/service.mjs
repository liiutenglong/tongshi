import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import http from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {brotliDecompressSync,gunzipSync} from 'node:zlib';
const repo=fileURLToPath(new URL('../',import.meta.url));
function get(base,path,encoding,method='GET',extra={}) {
  return new Promise((resolve,reject)=>{
    const request=http.request(base+path,{method,headers:{'Accept-Encoding':encoding,...extra}},res=>{
      const chunks=[];
      res.on('data',b=>chunks.push(b));res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });
    request.on('error',reject);request.setTimeout(6000,()=>request.destroy(Error('local HTTP timeout')));request.end();
  });
}
async function site(t,key='',base='') {
  const cwd=mkdtempSync(join(tmpdir(),'tongshi-local-test-'));
  const files=['server/agent.mjs','server/static.mjs','server/field.mjs','server/citations.mjs','src/data/statutes.json',
    ...readdirSync(join(repo,'dist'),{recursive:true}).filter(p=>/\.(?:js|css|html|woff2|json|br|gz)$/.test(p)).map(p=>'dist/'+p)];
  for(const file of files){const target=join(cwd,file);mkdirSync(join(target,'..'),{recursive:true});copyFileSync(join(repo,file),target)}
  const child=spawn(process.execPath,['server/agent.mjs'],{cwd,windowsHide:true,env:{...process.env,
    AGENT_PORT:'0',AGENT_HOST:'127.0.0.1',LLM_API_KEY:key,LLM_BASE:base,LLM_MODEL:'fixture',DEMO_ACCOUNT_BADGE:'001984',
    SESSION_SECRET:'',LAW_API_KEY:'',VITE_LAW_API_KEY:'',VITE_LLM_KEY:'',NODE_ENV:'test'}});
  const closed=once(child,'close');
  t.after(async()=>{if(child.exitCode===null)child.kill();await closed;rmSync(cwd,{recursive:true,force:true,maxRetries:3})});
  const url=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('startup timeout')),7000);
    child.stdout.on('data',str=>{const m=String(str).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);resolve(m[0])}});
    child.once('exit',()=>{clearTimeout(timer);reject(Error('server exited'))});
  });
  const login=await fetch(url+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({badge:'001984',password:'tongshi'})});
  assert.equal(login.status,200);assert.match(login.headers.get('cache-control'),/no-store/);
  const {token}=await login.json();assert.ok(token);
  const post=async(path,payload)=>{
    const res=await fetch(url+path,{method:'POST',body:JSON.stringify(payload),headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'}});
    assert.equal(res.status,200,path);assert.match(res.headers.get('cache-control'),/no-store/);
    if(path.includes('stream=0'))return (await res.json()).events;
    return (await res.text()).split(/\r?\n/).filter(s=>s.startsWith('data: {')).map(s=>JSON.parse(s.slice(6)));
  };
  return {url,post};
}

test('precompressed static responses, offline release manifest, HTTP cache and local-only lookup',async t=>{
  const {url,post}=await site(t);
  const worker=await get(url,'/sw.js','br');assert.equal(worker.status,200);assert.match(worker.headers['cache-control'],/no-cache/);
  const script=brotliDecompressSync(worker.body).toString();
  const {files}=JSON.parse(/const \{ version, files \} = ([\s\S]*?);\r?\n/.exec(script)[1]);
  assert.ok(Object.keys(files).some(p=>/OfflineDesk-.+\.js$/.test(p)));
  assert.ok(Object.keys(files).some(p=>/OfflineDesk-.+\.css$/.test(p)));
  assert.equal(existsSync(join(repo,'dist','portable.html')),false);
  const paths=Object.keys(files);let hasLaw=false;
  for (const path of paths) {
    assert.match(path,/^\/(?:index\.html|assets\/[\w.-]+\.(?:js|css)|fonts\/inter-latin\.woff2)$/);
    const res=await get(url,path,'gzip,br');assert.equal(res.status,200,path);
    const raw=res.headers['content-encoding']==='br'?brotliDecompressSync(res.body):res.body;
    if(raw.includes('中华人民共和国出境入境管理法'))hasLaw=true;
    assert.equal(createHash('sha256').update(raw).digest('hex'),files[path],path);
    assert.equal(res.body.length,Number(res.headers['content-length']));assert.match(res.headers.vary,/Accept-Encoding/);
  }
  assert.ok(hasLaw);
  assert.equal(paths.some(p=>/\/(glassFx|glassTextPainter|CompanionBody)-/.test(p)),false);
  const identity=await get(url,'/','identity');assert.equal(identity.headers['content-encoding'],undefined);
  const hint=/<script id="initial-screen">([\s\S]*?)<\/script>/.exec(identity.body.toString())[1];
  for (const [onLine,session,expected] of [[true,'','Login'],[true,'local','Workbench'],[false,'local','OfflineDesk'],[true,null,'Login']]) {
    const preload=[];let reads=0;
    runInNewContext(hint,{navigator:{onLine},localStorage:{getItem(){reads++;if(session===null)throw Error('denied');return session}},
      document:{head:{appendChild:n=>preload.push(n.href.slice(1))},createElement:()=>({})}});
    assert.equal(reads,onLine?1:0);
    assert.ok(preload.some(p=>p.startsWith('/assets/'+expected+'-') && p.endsWith('.js')));
    assert.ok(preload.every(p=>paths.includes(p)));
    if(expected!=='OfflineDesk') assert.ok(!preload.some(p=>/statutes-|Views-|glassFx-|OfflineDesk-|CompanionBody-|SpeedPanel-/.test(p)));
  }
  assert.equal(identity.status,200);assert.match(identity.headers['cache-control'],/no-cache/);
  for(const [accept,expected] of [['br, gzip','br'],['br;q=0, gzip','gzip'],['br;q=0, gzip;q=0',undefined],['gzip;q=1,br;q=0.3','gzip'],['*','br']]){
    const p=await get(url,'/',accept);assert.equal(p.headers['content-encoding'],expected);
    assert.deepEqual(expected==='br'?brotliDecompressSync(p.body):expected==='gzip'?gunzipSync(p.body):p.body,identity.body);
    const head=await get(url,'/',accept,'HEAD');assert.equal(head.body.length,0);assert.equal(head.headers['content-length'],p.headers['content-length']);
    assert.equal((await get(url,'/',accept,'GET',{'If-None-Match':p.headers.etag})).status,304);
  }
  assert.equal((await get(url,'/','*;q=0')).status,406);
  const events=await post('/api/analyse?stream=0',{input:'住在朋友家，没去派出所，但是朋友已经代办了住宿登记'});
  assert.equal(events[0].type,'field');assert.equal(events[0].field.topic,'住宿');assert.match(events[0].field.question,/地址/);
  assert.equal(events.find(e=>e.type==='tool').articles[0].id,'crj-39');assert.equal(events.at(-1).mock,true);
  assert.equal(events.some(e=>e.type==='result'),false);
  const unrelated=await post('/api/analyse',{input:'请问图书馆几点开门'});assert.ok(!unrelated.some(e=>e.type==='field'));
});

test('simulated model only – SSE boundaries, corrections, incomplete answer and citations',async t=>{
  let lastPrompt='',mode='ok',lastMessages=[];
  const fixture=http.createServer(async(req,res)=>{
    let buf='';for await(const chunk of req)buf+=chunk;
    const body=JSON.parse(buf);lastPrompt=body.messages[0].content;lastMessages=body.messages;
    const json=JSON.stringify({title:'测试',judgement:'请先核实。',steps:['核对当事人原话'],scriptZh:'您需要帮助吗？',scriptEn:'Do you need help?',note:'样本',citations:['《示例法》第九百九十九条']});
    const value=mode==='empty'?'':mode==='truncated'?json.slice(0,42):mode==='malformed'?'{"steps":[{"step":"示例"}]}':json;
    if (body.stream){res.writeHead(200,{'Content-Type':'text/event-stream'});for(let i=0;i<value.length;i+=7){res.write('data: '+JSON.stringify({choices:[{delta:{content:value.slice(i,i+7)}}]})+'\r\n\r\n')}
      res.end('data: [DONE]\r\n\r\n');}
    else res.end(JSON.stringify({choices:[{message:{content:value}}]}));
  });
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));t.after(()=>fixture.close());
  const {post}=await site(t,'fixture-only','http://127.0.0.1:'+fixture.address().port);
  const question={input:'有个游客护照丢了，请帮忙'};
  const first=await post('/api/analyse',question);assert.equal(first[0].field.topic,'证件');
  assert.equal(first.filter(e=>e.type==='delta').map(e=>e.text).join(''),'请先核实。');
  assert.ok(first.some(e=>e.type==='result'));assert.equal(first.at(-1).mock,false);
  const follow={original:'原先以为是住宿登记',title:'住宿登记',provisionIds:['crj-39'],history:[{role:'user',content:'更正，实际只咨询《中华人民共和国出境入境管理法》第38条'}]};
  const chat=await post('/api/chat',follow);
  assert.match(lastPrompt,/第三十八条/);assert.doesNotMatch(lastPrompt,/第三十九条|原先以为是住宿登记/);
  assert.deepEqual(chat.find(e=>e.type==='chat').data.citations,[]);assert.ok(chat.some(e=>e.type==='verify'));
  // 12 组双轮，仅检查上下文和候选检索。模型输出来自本机替身。
  const corpus=JSON.parse(readFileSync(join(repo,'src/data/statutes.json'),'utf8'));
  const titles=['crj-38','crj-39','crj-43','crj-41','crj-29','crj-78','tl-22','za-9','za-51','ga-75','ga-241','wb-57'];
  for (const [i,id] of titles.entries()) {
    const row=corpus.find(x=>x.id===id), prior=corpus.find(x=>x.id===titles[(i+1)%titles.length]);
    const fact=`《${row.law}》${row.article}`, old=`《${prior.law}》${prior.article}`;
    const firstRound=await post('/api/analyse?stream=0',{input:`我想核对${old}`});
    assert.ok(firstRound.some(e=>e.type==='tool' && e.articles.some(a=>a.id===prior.id)),old);
    const corrected=`原来查的是${old}，更正为${fact}。请列出需核实的情况。`;
    const next=await post('/api/chat?stream=0',{original:old,title:prior.topic,provisionIds:[prior.id],history:[
      {role:'user',content:'上一轮原话 '+old},{role:'assistant',content:'旧回复暂未核对'},
      {role:'user',content:corrected}]});
    assert.ok(next.some(e=>e.type==='chat'),fact);
    assert.ok(lastPrompt.includes(fact) && !lastPrompt.includes(old),`${old} -> ${fact}`);
    assert.ok(!JSON.stringify(lastMessages).includes('旧回复暂未核对'));
    assert.equal(lastMessages.at(-1).content,corrected);
  }
  console.log('12/12 corrections: fixture model, real local search and context');
  const still=lastMessages;
  const offlineFollow=await post('/api/chat?stream=0',{original:'已申请签证延期',localOnly:true,history:[{role:'user',content:'更正，朋友代办了住宿登记。'}]});
  assert.equal(offlineFollow.at(-1).mock,true);assert.strictEqual(lastMessages,still);
  await post('/api/chat?stream=0',{original:'My passport is missing.',provisionIds:['tl-23'],history:[{role:'user',content:'I found it in my bag.'}]});
  assert.doesNotMatch(lastPrompt,/My passport is missing|外国人入境出境管理条例》第二十三条/);assert.match(lastPrompt,/找回/);
  for(mode of ['truncated','empty','malformed']) {
    for(const path of ['/api/analyse','/api/analyse?stream=0']){
      const items=await post(path,question);
      assert.ok(items.some(e=>e.type==='incomplete'));assert.ok(!items.some(e=>e.type==='result'));
      assert.ok(!items.some(e=>e.type==='delta'&&/[{}]|scriptZh|steps/.test(e.text)));
    }
    const reply=await post('/api/chat?stream=0',follow);assert.ok(reply.some(e=>e.type==='error'));assert.ok(!reply.some(e=>e.type==='chat'));
  }
});

// 与人工复核清单分开计分。只检查真实 HTTP 返回的本地问句及候选，不代填模型或教师的复核结果。
test('12 fictional conversations update local questions without any model, including ambiguous reports',async t=>{
  const {post}=await site(t);
  const rows=JSON.parse(readFileSync(join(repo,'tests/rounds.json'),'utf8'));
  // 对外句改成「有人受伤吗？需要急救吗？」以后，这里断言伤情/急救；现场安全与增援属内部提醒，另行断言。
  const patterns=[[/地址和日期/,/另外办/],[/留宿/,/地址和日期/],[/身份证件/,/监护人/],[/最后一次/,/找回/],
    [/入境/,/受理回执/],[/报酬/,/具体帮/],[/报酬/,/许可的范围/],[/受伤|急救/,/急救|受伤/],[/安全|严重/,/口译员/],
    [null,null],[/哪一种证件/,/哪一种证件/],[/哪一种登记/,/地址和日期/]];
  assert.equal(rows.length,patterns.length);
  for(const [i,row] of rows.entries()){
    const {topic:scene,original,extra}=row;
    const first=await post('/api/analyse?stream=0',{input:original});
    const follow=await post('/api/chat?stream=0',{original,localOnly:true,history:[{role:'user',content:extra}]});
    for(const [j,events] of [first,follow].entries()){
      const field=events.find(e=>e.type==='field')?.field;
      assert.equal(events.at(-1).mock,true);
      if(patterns[i][j]){assert.match(field?.question??'',patterns[i][j],scene);assert.match(field.en,/\?$/)}else assert.equal(field,undefined);
      if(!field?.terms.length)assert.deepEqual(events.find(e=>e.type==='tool').articles,[]);
    }
  }
  const fixed=await post('/api/chat?stream=0',{original:'住宿登记',localOnly:true,replace:true,history:[{role:'user',content:'只想问路'}]});
  assert.equal(fixed.some(e=>e.type==='field'),false);assert.deepEqual(fixed.find(e=>e.type==='tool').articles,[]);
  for (const [input,match] of [['有人胸痛',/急救|受伤/],['有人倒地失去意识',/急救|受伤/],['I need an interpreter.',/口译员/],['没有人受伤',null],['我不需要找翻译',null],['I have not found it.',null]]){
    const result=await post('/api/analyse?stream=0',{input});const f=result.find(e=>e.type==='field');
    if(match){assert.match(f.field.question,match);
      // 伤情类：对外句只问伤情/急救，救助与增援必须写在内部提醒里
      if(/急救/.test(String(match)))assert.match(f.field.question+'\u0000'+f.field.reminder,/救助|支援|救治/);}
    else assert.equal(f,undefined);
  }
});
