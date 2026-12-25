/** 本机验收。每次建立临时站点，独立账号、空配置，仅允许回环访问。 */
import {spawn} from 'node:child_process';
import {copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
const repo=fileURLToPath(new URL('../',import.meta.url));
const testing=process.argv.includes('--ephemeral');
const speech=process.env.TONGSHI_SPEECH_LAB || (process.argv.includes('--voice') ? resolve(repo,'../voice-lab') : '');
const parent=realpathSync(tmpdir());
const folder=realpathSync(mkdtempSync(join(parent,'tongshi-lab-')));
let worker;
function cleanup(){
  if(worker?.exitCode===null) worker.kill();
  if(!existsSync(folder))return;
  const path=realpathSync(folder);
  if(path!==folder || dirname(path)!==parent || !/^tongshi-lab-[\w-]{6}$/.test(basename(path)))return;
  try {rmSync(path,{recursive:true,force:true,maxRetries:4})}
  catch { console.warn('未能清理本次临时演示目录。',folder) }
}
process.once('exit',cleanup);
for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,()=>process.exit(0));
// 不继承业务密钥、代理、服务器目录或旧配置。语音也只使用显式选定的本机模型。
const env={};
for(const key of ['SystemRoot','WINDIR','PATH','TEMP','TMP','TMPDIR','LANG','ASR_FFMPEG']) {
  if(process.env[key])env[key]=process.env[key];
}
async function voice(dir){
  const python=join(dir,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  if(!existsSync(python))throw Error('找不到独立语音环境，请核对 server/asr/README.md');
  const model=join(dir,'models');
  for(const file of ['model.int8.onnx','tokens.txt']) if(!existsSync(join(model,'sensevoice',file)))throw Error('本地 SenseVoice 文件未备齐');
  const child=worker=spawn(python,['-B','-X','utf8',join(repo,'server/asr_server.py')],{
    cwd:folder,windowsHide:true,stdio:['ignore','pipe','inherit'],env:{...env,ASR_PORT:'0',ASR_MODEL_DIR:model,
      ASR_REQUIRE_SENSEVOICE:'1',ASR_PRELOAD_MULTILINGUAL:'0',HF_HUB_OFFLINE:'1',PYTHONUTF8:'1'}});
  let ready=false;
  const port=await new Promise((accept,reject)=>{
    const timer=setTimeout(()=>reject(Error('本机语音启动超时')),60000);
    const lines=createInterface({input:child.stdout});
    lines.on('line',line=>{
      const match=/ASR ready: sensevoice at 127\.0\.0\.1:(\d+)/.exec(line);
      if(match){clearTimeout(timer);accept(Number(match[1]))}
    });
    child.once('error',err=>{clearTimeout(timer);reject(err)});
    child.once('exit',()=>{
      clearTimeout(timer);
      if(ready){console.error('本机识别进程已退出，请重新启动测试站。');process.exit(1)}
      reject(Error('本机语音未就绪'));
    });
  });
  const status=await fetch(`http://127.0.0.1:${port}/health`,{signal:AbortSignal.timeout(3000),redirect:'error'});
  const info=await status.json();
  if(!status.ok||!info.ready||!info.sensevoice||child.exitCode!==null)throw Error('本机语音检查失败');
  ready=true;
  return port;
}
try {
  for (const file of ['server/agent.mjs','server/field.mjs','server/citations.mjs','server/static.mjs','src/data/statutes.json']){
    const target=join(folder,file);mkdirSync(dirname(target),{recursive:true});copyFileSync(join(repo,file),target);
  }
  cpSync(join(repo,'dist'),join(folder,'dist'),{recursive:true,preserveTimestamps:true});
  let asr=0;
  if(speech){
    try {asr=await voice(resolve(speech))}
    catch(err){if(worker?.exitCode===null)worker.kill();console.warn(err.message,'本次保留文字功能。')}
  }
  process.env={...env,NODE_ENV:'test',TONGSHI_LAB:'1',AGENT_HOST:'127.0.0.1',AGENT_PORT:testing?'0':'18787',
    ASR_PORT:String(asr),DEMO_ACCOUNT_BADGE:'001984'};
  console.log(`通事本机测试站 · 仅限虚构样本 · ${asr?'语音已接入':'文字模式'}`);
  console.log('演示警号 001984，密码 tongshi。真实模型、外部检索、翻译、邮件和播报已关闭。');
  console.log('按 Ctrl+C 或输入 stop 回车结束。');
  if(process.stdin.readable)createInterface({input:process.stdin}).on('line',value=>{if(value.trim()==='stop')process.exit(0)});
  process.once('uncaughtException',err=>{
    console.error(err.code==='EADDRINUSE'?'测试端口已被占用，请先关闭之前的测试站。':err.message);process.exit(1);
  });
  await import(pathToFileURL(join(folder,'server/agent.mjs')).href);
} catch(err){console.error(err.message);process.exit(1)}
