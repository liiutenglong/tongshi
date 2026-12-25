// No browser or microphone. Exercise the real hook against fake React/MediaRecorder.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
const source = readFileSync(new URL('../../src/lib/voiceInput.ts',import.meta.url),'utf8');
const {outputText} = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
const changes=[], answers=[], requests=[];
const react = {
  useCallback: f=>f, useEffect: f=>f(), useRef: current=>({current}),
  useState: initial=>[typeof initial==='function'?initial():initial, x=>changes.push(x)],
};
let stopCount=0, mediaCount=0, rec, cancel;
class Recorder {
  static isTypeSupported(s){return s.includes('webm');}
  constructor(){rec=this;this.state='inactive';}
  start(){this.state='recording';}
  stop(){this.state='inactive';this.onstop?.();}
  finish(size){this.ondataavailable({data:new Blob([new Uint8Array(size)])});this.state='inactive';return this.onstop();}
}
const api={};
vm.runInNewContext(outputText,{
  exports:api, Blob, MediaRecorder:Recorder,
  navigator:{mediaDevices:{getUserMedia:async()=>{mediaCount++;return {getTracks:()=>[{stop(){stopCount++;}}]};}}},
  window:{isSecureContext:true,addEventListener:(_,f)=>{cancel=f;},setTimeout(){},clearTimeout(){}},
  require:id=>id==='react'?react:{transcribeAudio:(blob,_,engine)=>new Promise((resolve,reject)=>requests.push({blob,engine,resolve,reject}))},
});
const voice=api.useVoiceInput({token:'dummy',onText:t=>answers.push(t)});
await Promise.all([voice.start(),voice.start()]);
assert.equal(mediaCount,1);
await rec.finish(10);
assert.equal(requests.length,0);
await voice.start(); const pending=rec.finish(1000);
assert.equal(requests[0].engine,'sensevoice');
assert.equal(requests[0].blob.size,1000);
cancel(); requests[0].reject(new Error('stale error'));await pending;
assert.ok(!changes.includes('stale error'));
await voice.start(); const stale=rec.finish(1000);cancel();
requests[1].resolve({text:'stale',language:'en'});await stale;
assert.deepEqual(answers,[]);
await voice.start(); const good=rec.finish(1000);
requests[2].resolve({text:'我没有登记',language:'zh'});await good;
assert.deepEqual(answers,['我没有登记']);
assert.equal(api.appendVoiceText('原文',answers[0]),'原文，我没有登记');
await voice.start();rec.onerror();assert.equal(rec.onstop,null);
assert.equal(stopCount,5);assert.equal(requests.length,3);
console.log('PASS: fake media only, duplicate start, short audio, stale success/error, append, recorder cleanup');

for (const [text,pattern] of [
  ['我需要译名翻译。', /实际人数/], ['请帮我找匿名翻译。', /实际人数/],
  ['我需要域名翻译。', /实际人数/], ['上各月25号入境。', /月份和日期/], ['我上4月25号到达。', /月份和日期/],
  ['I arrived on May 1, not May 5.', /否定.*日期/], ['It was two people, not twelve.', /否定.*人数/],
]) assert.match(api.voiceReviewHint(text, 'zh'), pattern);
