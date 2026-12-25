import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';

function load(component, react = React, globals = {}) {
  const file = new URL('../src/components/' + component + '.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {fileName:component+'.tsx',
    compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const exports = {};
  vm.runInNewContext(outputText, {...globals,exports,require(name){
    if (name === 'react') return react;
    if (name === 'react/jsx-runtime') return jsx;
    if (name === './BrandMarkIcon') return {BrandMarkIcon:load('BrandMarkIcon')};
    if (name.endsWith('.css')) return {};
    throw Error(name);
  }});
  return exports[component];
}
const data={user:{name:'演示',unit:'工作台'},visible:true,onHome(){},onOffline(){}};
const TopBar=load('TopBar');
test('top bar keeps one offline action and separates its preparation from connectivity',()=>{
  for (const network of ['up','checking','slow','down','offline']){
    for (const offlineReady of [true,false]){
      const html=renderToStaticMarkup(jsx.jsx(TopBar,{...data,network,offlineReady}));
      assert.ok(html.includes('class="top"') && html.includes('role="status"'));
      assert.equal(html.match(/class="desk-entry"/g)?.length,1);
      assert.equal(html.match(/<button/g)?.length,2);
      assert.equal(html.includes('is-warning'),network==='down'||network==='offline');
      assert.equal(html.includes('资料已备妥'),offlineReady);
      assert.equal(html.includes('资料尚未备妥'),!offlineReady);
      assert.equal(html.includes('正在重连'),network==='slow');
      assert.equal(html.includes('服务未连接'),network==='down');
      assert.equal(html.includes('未联网'),network==='offline');
      assert.ok(!html.includes('连接中断') && !html.includes('✓'));
    }
  }
  const result=renderToStaticMarkup(jsx.jsx(load('EdgeBlur'),{}));
  assert.equal(result.includes('edge-blur-top'),false);
  assert.ok(result.includes('edge-blur-bottom'));
});
test('scroll sentinel toggles glass, disconnects cleanly and preserves actions',()=>{
  let scroll=false,observed=false,removed=0,callback,cleanup,home=0,desk=0;
  const point={};
  const Top=load('TopBar',{
    useRef(){return {current:point}},
    useState(){return [scroll,(v)=>{scroll=v}]},
    useLayoutEffect(fn){if (!cleanup) cleanup=fn()},
  },{window:{scrollY:0},IntersectionObserver:class {
    constructor(fn){callback=fn}
    observe(s){assert.equal(s,point);observed=true}
    disconnect(){removed++}
  }});
  const view=()=>Top({...data,network:'up',offlineReady:true,onHome:()=>home++,onOffline:()=>desk++}).props.children[1];
  assert.equal(view().props.className,'top');assert.equal(observed,true);
  callback([{isIntersecting:false}]);assert.equal(view().props.className,'top is-scrolled');
  callback([{isIntersecting:true}]);assert.equal(view().props.className,'top');
  view().props.children[2].props.children[1].props.onClick();
  view().props.children[0].props.onClick();
  assert.equal(desk,1);assert.equal(home,1);
  cleanup();assert.equal(removed,1);
});

