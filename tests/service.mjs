import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomBytes,scryptSync} from 'node:crypto';
import {writeFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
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
  // 账号夹具每次随机生成，密码与测试目录均不复用。
  const review = {badge:'TS000001',password:randomBytes(18).toString('base64url')};
  const salt = randomBytes(16).toString('hex');
  mkdirSync(join(cwd,'data'),{recursive:true});
  writeFileSync(join(cwd,'data/contest-review.json'),JSON.stringify({badge:review.badge,salt,
    hash:scryptSync(review.password,salt,64).toString('hex')}));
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
    if(path === '/api/scripts')return (await res.json()).scripts;
    if(path.includes('stream=0'))return (await res.json()).events;
    return (await res.text()).split(/\r?\n/).filter(s=>s.startsWith('data: {')).map(s=>JSON.parse(s.slice(6)));
  };
  return {url,post,review};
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
  await checkStayFlow(t);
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

// 每种错误都通过临时服务的真实 HTTP 路径，外部模型由可控的分块响应代替。
async function checkStayFlow(t) {
  const input = '外国朋友住在我家，他自己没去派出所。我已经帮他网上办过住宿登记了，还要核实什么？';
  const safe = {title:'核实住宿情况', judgement:'请核实本次入住的登记记录。', steps:['先核对地址和日期'],
    scriptZh:'有这次入住的登记记录吗？', scriptEn:'Do you have a record for this stay?', note:'记录待核对。'};
  let value;
  const fixture = http.createServer(async (req,res) => {
    let body=''; for await (const buf of req) body += buf;
    const request = JSON.parse(body);
    if (!request.stream) return res.end(JSON.stringify({choices:[{message:{content:value}}]}));
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    for(let i=0; i<value.length; i+=5) {
      res.write('data: '+JSON.stringify({choices:[{delta:{content:value.slice(i,i+5)}}]})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>fixture.listen(0,'127.0.0.1',resolve));
  t.after(()=>fixture.close());
  const {url,post,review}=await site(t,'local-test','http://127.0.0.1:'+fixture.address().port);
  const login=await fetch(url+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(review)});
  assert.equal(login.status,200);
  const {token,user}=await login.json();assert.equal(user.review,true);
  const headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const config=await (await fetch(url+'/api/agent',{headers})).json();
  assert.ok(config.active.configured && config.active.isDemo && !config.active.keyHint && !config.active.hasOwnKey);
  const devices=await (await fetch(url+'/api/account/sessions',{headers})).json();
  assert.deepEqual(devices.sessions,[]);
  for (const [method,path] of [['PATCH','account'],['POST','agent'],['POST','agent/reset'],['POST','account/sessions/revoke']]) {
    const reply=await fetch(url+'/api/'+path,{method,headers,body:'{}'}); assert.equal(reply.status,403,path);
  }
  value=JSON.stringify(safe);
  const first=await fetch(url+'/api/analyse?stream=0',{method:'POST',headers,body:JSON.stringify({input})});
  assert.equal((await first.json()).result.wordingSource,'model');
  assert.equal((await fetch(url+'/api/logout',{method:'POST',headers,body:'{}'})).status,200);
  console.log('Reviewer: login, model, separate settings, isolated devices, logout');
  const defects = [
    {title:'网上登记已生效'}, {judgement:'网上办理的住宿登记具有同等法律效力，无需补办。'},
    {steps:['请告知当事人登记已完成。']}, {scriptZh:'登记信息有效，您还有问题吗？'},
    {scriptEn:'Your registration is valid. Can I help you?'}, {note:'无违法风险'},
    {scriptEn:'You have already completed the registration. Anything else?'},
    {judgement:'登记已经成功。请核实地址。'}, {note:'未去现场，必须补办。'},
    {scriptZh:'无需再次登记，您清楚了吗？'}, {scriptEn:'There is no need to register. Is that clear?'},
  ];
  for (const defect of defects) {
    value=JSON.stringify({...safe,...defect});
    for(const route of ['/api/analyse','/api/analyse?stream=0']) {
      const events=await post(route,{input});
      const result=events.find(e=>e.type==='result').data;
      assert.equal(result.wordingSource,'local',JSON.stringify(defect));
      assert.equal(result.evidenceStatus,'unverified');
      assert.match(result.scriptZh,/地址和日期/);
      assert.match(result.scriptEn,/address and dates/);
      const visible=events.filter(e=>['delta','result','chat'].includes(e.type));
      assert.ok(!JSON.stringify(visible).includes(String(Object.values(defect)[0])),JSON.stringify(defect));
      if (!route.includes('?')) assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),[result.judgement]);
    }
  }
  const fix={original:input,history:[{role:'user',content:'更正，他住在酒店，前台已经代办了住宿登记。'}]};
  for(const route of ['/api/chat','/api/chat?stream=0']) {
    value=JSON.stringify({...safe,note:'登记已生效'});
    const events=await post(route,fix);
    const answer=events.find(e=>e.type==='chat').data;
    assert.match(answer.scriptZh,/酒店前台/);assert.match(answer.scriptEn,/front desk/);
    assert.doesNotMatch(JSON.stringify(events),/已生效|朋友代办/);
  }
  value='网上登记已生效，无需补办。';
  const brief=await post('/api/brief',{input});
  assert.doesNotMatch(JSON.stringify(brief),/已生效|无需补办/);
  value=JSON.stringify({scripts:[{zh:'登记已生效',en:'It is valid.'}]});
  const scripts=await post('/api/scripts',{input});
  assert.match(scripts[0].zh,/地址和日期/);assert.doesNotMatch(scripts[0].en,/valid/);
  value=JSON.stringify(safe);
  const pass=await post('/api/analyse',{input:'A friend registered my stay online. I have no receipt.'});
  assert.match(pass[0].field.question,/回执/);
  assert.equal(pass.find(e=>e.type==='result').data.wordingSource,'model');
  value='{"judgement":"网上登记已生效。","steps":[';
  const cut=await post('/api/analyse',{input});
  assert.ok(cut.some(e=>e.type==='incomplete') && !cut.some(e=>['delta','result'].includes(e.type)));
  console.log('Stay checks: 11 unsupported claims × 2 delivery modes, correction, brief, scripts, valid and truncated output');
}
