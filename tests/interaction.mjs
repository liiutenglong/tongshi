// Run actual TSX control flow in a deterministic hook harness. No browser timing or rendering is inferred.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
const jsx=(type,props)=>({type,props});
const components=new Map();
function load(name,scope={},imports={}) {
  if(!components.has(name)) {
    const source=readFileSync(new URL('../src/'+name,import.meta.url),'utf8').replaceAll('import.meta.env.BASE_URL',"'/'");
    components.set(name,ts.transpileModule(source,{fileName:name,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText);
  }
  const values={};
  runInNewContext(components.get(name),{...scope,exports:values,require:id=>{
    if(id==='react/jsx-runtime')return {jsx,jsxs:jsx};
    if(Object.hasOwn(imports,id))return imports[id];
    if(id.endsWith('.css'))return {};
    throw Error('Unhandled module '+id);
  }});
  return values;
}
function hooks() {
  let index=0,queue=[];
  let slots=[];
  function useEffect(fn,deps) {
    const i=index++,before=slots[i];
    if(!before || !deps || deps.some((v,j)=>!Object.is(before.deps[j],v)))queue.push(()=>{
      before?.clean?.();slots[i]={deps,clean:fn()};
    });
  }
  return {api:{
    useState(initial){const i=index++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
      return [slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}];},
    useRef(current){const i=index++;return slots[i]??={current}},useEffect,useLayoutEffect:useEffect},
    render(fn){index=0;const result=fn();const effects=queue;queue=[];for(const effect of effects)effect();return result},
    unmount(){for(const v of slots)v?.clean?.();slots=[]}};
}
function clock(reduce=false) {
  let now=0,seq=0,count=0;const tasks=new Map(),listeners={},h=hooks();
  const add=(cb,ms)=>{tasks.set(++seq,{at:now+ms,cb});return seq};const remove=id=>tasks.delete(id);
  const scope={performance:{now:()=>now},matchMedia:q=>({matches:reduce&&q.includes('reduced-motion')}),
    document:{documentElement:{style:{overflow:'auto'}}},window:{addEventListener:(k,v)=>listeners[k]=v,removeEventListener:k=>delete listeners[k],
      setTimeout:add,setInterval:()=>-1},clearTimeout:remove,clearInterval:remove};
  const {BootSplash}=load('components/BootSplash.tsx',scope,{react:h.api});
  const render=(ready)=>h.render(()=>BootSplash({ready,onFinish(){count++}}));
  return {render,step(){const [id,task]=[...tasks.entries()][0];tasks.delete(id);now=task.at;task.cb();return render(true)},
    at:ms=>now=ms,count:()=>count,now:()=>now,pending:()=>tasks.size,key:key=>listeners.keydown({key,preventDefault(){}}),
    cleanup(){h.unmount();assert.equal(tasks.size,0);assert.equal(scope.document.documentElement.style.overflow,'auto');assert.equal(listeners.keydown,undefined)}};
}
test('intro waits for actual page, one skip is enough, keyboard and reduced motion',()=>{
  for(const action of ['touch','Enter','Escape',' ','reduce']){
    const c=clock(action==='reduce'), splash=c.render(false);
    if(action==='touch')splash.props.onClick();else if(action!=='reduce')c.key(action);
    c.at(4900);c.render(false);assert.equal(c.pending(),0);assert.equal(c.count(),0);
    c.render(true);assert.equal(c.count(),1);c.cleanup();
  }
});
test('auto exit after fast or delayed page, CSS and timeout do not double finish',()=>{
  for(const ready of [15,1800]){
    const c=clock();c.render(false);c.at(ready);c.render(true);
    for(const stage of ['logo','charging','zooming']){
      const screen=c.step();assert.equal(screen.props.className,`boot-splash is-${stage}`);
      if(stage==='zooming'){
        screen.props.onAnimationEnd({target:{},currentTarget:{}});assert.equal(c.count(),0);
        if(ready<100) {const node={};screen.props.onAnimationEnd({target:node,currentTarget:node});assert.equal(c.count(),1)}
      }
    }
    c.step();assert.equal(c.count(),1);assert.ok(c.now()-ready<=(ready===15?1345:655));c.cleanup();
  }
});
test('09 default, old automatic selection, explicit choice and read failure',()=>{
  let raw=null;const backdrop=load('components/Backdrop.tsx',{localStorage:{getItem(){if(raw==='fail')throw Error('private');return raw},setItem(_,value){raw=value}}},{react:{}});
  assert.equal(backdrop.PHOTOS.length,18);assert.equal(backdrop.PHOTOS[8].file,'starry.jpg');
  for(raw of [null,'','bad json','fail','{"kind":"photo","photo":7,"auto":true}','{"kind":"photo","photo":-1,"auto":false}'])assert.equal(backdrop.loadBackdrop().photo,8);
  assert.equal(backdrop.saveBackdrop({kind:'photo',photo:7,auto:false}),true);assert.equal(backdrop.loadBackdrop().photo,7);
  backdrop.saveBackdrop(backdrop.defaultPhoto());assert.equal(backdrop.loadBackdrop().photo,8);
});
function find(node,predicate) {
  if(Array.isArray(node))return node.flatMap(n=>find(n,predicate));
  if(!node?.props)return [];
  return [...(predicate(node)?[node]:[]),...find(node.props.children,predicate)];
}
test('offline desk renders all 17 public pairs and resets only on request, direct article search',()=>{
  const h=hooks();const checks=load('data/checks.ts');const data=JSON.parse(readFileSync(new URL('../src/data/statutes.json',import.meta.url)));
  const ShowPhrase=()=>{};
  const {OfflineDesk}=load('components/OfflineDesk.tsx',{performance:{mark(){}}}, {react:h.api,'../data/checks':checks,'../data/statutes.json':{default:data},'./BrandMarkIcon':{},'./ShowPhrase':{ShowPhrase}});
  const desk=()=>h.render(()=>OfflineDesk({online:false,onExit(){}}));
  const deskPage=desk();const child=page=>find(page,n=>n.props.className==='od-content')[0].props.children.type;
  const question=child(deskPage);h.unmount();const q=()=>h.render(question);
  const buttonList=(node,name)=>find(find(node,n=>n.props.className===name)[0],n=>n.type==='button');
  let count=0;
  for(let i=0;i<5;i++){
    buttonList(q(),'od-topic-list')[i].props.onClick();const options=buttonList(q(),'od-answers');
    for(const btn of options){btn.props.onClick();const card=find(q(),n=>n.type===ShowPhrase)[0];
      assert.equal(card.props.offline,true);assert.deepEqual(Object.keys(card.props).sort(),['lang','offline','source','text']);
      assert.ok(card.props.text.endsWith('?'));assert.equal(find(q(),n=>n.type===ShowPhrase)[0].props.source,card.props.source);count++}
  }
  assert.equal(count,17);find(q(),n=>n.props.className==='od-reset')[0].props.onClick();assert.equal(find(q(),n=>n.type===ShowPhrase)[0].props.text,checks.checks['c-reg'][0].en);
  // Use a separate hook scope for the other component, as React would on a tab change.
  const l=hooks();const {OfflineDesk:Desk}=load('components/OfflineDesk.tsx',{performance:{mark(){}}}, {react:l.api,'../data/checks':checks,'../data/statutes.json':{default:data},'./BrandMarkIcon':{},'./ShowPhrase':{ShowPhrase}});
  const d=()=>l.render(()=>Desk({online:false,onExit(){}}));buttonList(d(),'od-modes')[1].props.onClick();const Library=child(d());
  l.unmount();const library=()=>l.render(Library);const search=term=>{find(library(),n=>n.type==='input')[0].props.onChange({target:{value:term}});return find(library(),n=>n.type==='article')};
  search('');assert.equal(search('').length,data.length);assert.equal(search('出境入境管理法 第39条').length,1);assert.equal(search('出境入境管理法 9999').length,0);
});

test('timing panel keeps missing values empty, never mixes successive tasks or non-timing content',()=>{
  const {timings}=load('components/SpeedPanel.tsx',{}, {react:{}});
  const marks=[['page-ready',620.2],['interactive',1200.6],['query',1340],['question-ready',1361],['display-click',2100],['display-frame',2117]]
    .map(([name,startTime])=>({name:'tongshi:'+name,startTime,detail:'fictional input'}));
  assert.deepEqual([...timings(marks)],[620,1201,580,21,17,null]);
  marks.push({name:'tongshi:query',startTime:2540},{name:'tongshi:display-click',startTime:2678});
  assert.deepEqual([...timings(marks)],[620,1201,580,null,null,null]);
  assert.deepEqual([...timings([])],Array(6).fill(null));
});
test('translator stops playback before edits and language changes, locks controls while listening',async()=>{
  const h=hooks(), voice={busy:false,recording:false,supported:true};let speaking=false, stopped=0;
  const {Translator}=load('components/Translator.tsx',{window:{setInterval:()=>1,clearInterval(){}},AbortController},{react:h.api,'./ShowPhrase':{},'../lib/agent':{translateText:async()=>({text:'Have you registered?'})},
    '../lib/languages':{LANGUAGES:[{label:'英语',name:'英语',code:'en-US'}]},'./VoiceWave':{},
    '../lib/speech':{canSpeak:()=>true,stopSpeaking:()=>{speaking=false;stopped++},speak:()=>{speaking=true;return true}},'../lib/voiceInput':{useVoiceInput:()=>voice}});
  const page=()=>h.render(()=>Translator({token:'dummy'}));
  const get=(type,name)=>find(page(),n=>n.type===type && (!name || n.props.className===name || n.props.children===name))[0].props;
  get('textarea').onChange({target:{value:'是否办过登记？'}});await get('button','tr-go').onClick();
  get('button','播报').onClick();assert.ok(speaking);get('textarea').onChange({target:{value:'更正'}});assert.ok(!speaking);
  assert.equal(find(page(),n=>n.props.className==='tr-out').length,0);
  await get('button','tr-go').onClick();get('button','播报').onClick();get('select').onChange({target:{value:'zh-CN'}});assert.ok(!speaking);
  voice.recording=true;assert.ok(get('select').disabled && get('button','tr-clear').disabled && get('textarea').readOnly);
  voice.busy=true;voice.recording=false;assert.ok(get('button','tr-swap').disabled && get('button','tr-go').disabled);
  h.unmount();assert.ok(stopped>=4);
});
