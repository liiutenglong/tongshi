import { ShowPhrase } from './ShowPhrase';
import { Evidence } from './Evidence';
import { useEffect, useState } from 'react';
import { runChatFallback, runAgent, runAgentFallback, type AgentEvent, type AgentResult, type FieldCheck } from '../lib/agent';
import type { LawArticle } from '../lib/legal';
import { AgentCard } from './AgentCard';
import { FollowUp } from './FollowUp';

/** 只使用同源服务。来源、是否启用模型以及引用告警均来自本轮事件。 */
export function AiFallback({input,token,onLocal}: {input:string;token:string;onLocal:()=>void}) {
  const [field,setField]=useState<FieldCheck|null>(null);
  const [steps,setSteps] = useState<string[]>([]);
  const [articles,setArticles] = useState<LawArticle[]>([]);
  const [origin,setOrigin] = useState('');
  const [preview,setPreview] = useState('');
  const [result,setResult] = useState<AgentResult | null>(null);
  const [warning,setWarning] = useState<string[]>([]);
  const [error,setError] = useState('');
  const [done,setDone] = useState(false);
  const [mock,setMock] = useState(false);
  const [round,setRound] = useState(0);
  const [extra,setExtra]=useState('');
  const [update,setUpdate]=useState<{text:string,replace:boolean}|null>(null);
  const [slow,setSlow] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    setSlow(false);
    const tip = window.setTimeout(()=>setSlow(true), 6500);
    const deadline = window.setTimeout(()=>{
      ac.abort();setPreview('');setResult(null);setDone(true);
      setError('等待超过 35 秒，已停止本次等待。可先用本地问句，或稍后重试。');
    },35000);
    const clearTimers=()=>{ window.clearTimeout(tip); window.clearTimeout(deadline); };
    function reset() {
      setField(null); setSteps([]); setArticles([]); setOrigin(''); setPreview(''); setWarning([]);
      setError(''); setDone(false); setMock(false); setResult(null);
    }
    function handle(e: AgentEvent) {
      if (ac.signal.aborted) return;
      if (e.type==='done' || e.type==='error') clearTimers();
      switch (e.type) {
        case 'field':setField(e.field);break;
        case 'incomplete':setPreview('');setResult(null);setError(e.message);break;
        case 'step': setSteps(s=>[...s,e.name]); break;
        case 'tool': setArticles(e.articles); setOrigin(e.fallback ? '在线检索未完成，已转本地' : e.local ? '本地检索' : '含在线检索'); break;
        case 'delta': setPreview(t=>t+e.text); break;
        case 'result': setArticles(e.articles); setResult(e.data); break;
        case 'verify': setWarning(e.unmatched); break;
        case 'error': setDone(true); setError('服务暂未完成研判，请检查模型设置或重试。'); break;
        case 'done': setDone(true); setMock(!!e.mock); break;
      }
    }
    reset();
    if(update){
      void runChatFallback({original:update.replace?'':input,history:[{role:'user',content:update.text}],localOnly:true,replace:update.replace},token,ac.signal)
        .then(events=>{if(!events.some(e=>e.type==='done' && e.mock))throw Error('incomplete');events.forEach(handle)})
        .catch(()=>{if(!ac.signal.aborted){clearTimers();setDone(true);setMock(true);setError('补充核实暂时未完成，原文已保留。请重试或选择本地问句。')}});
      return ()=>{clearTimers();ac.abort()};
    }
    void runAgent(input,token,handle,ac.signal).catch(async () => {
      if (ac.signal.aborted) return;
      reset();
      try {
        const events = await runAgentFallback(input,token,ac.signal);
        if (!events.some(e=>e.type==='done')) throw new Error('incomplete');
        events.forEach(handle);
      } catch {
        if (!ac.signal.aborted) {clearTimers();setDone(true);setError('服务未连接，请稍后重试。也可以打开“情形”查看本地问句。');}
      }
    });
    return () => {clearTimers();ac.abort();};
  },[input,token,round,update]);
  const check=field && <section className="r-block field-check field-first">
    <div className="field-label">先核实 · {field.topic}<span>本地问句 · 内部</span></div>
    <p className="check-note is-officer" aria-live="polite"><b>民警提示</b>{field.reminder}</p>
    <p className="check-note">{field.question}</p><p className="r-en" lang="en">{field.en}</p>
    <ShowPhrase source={field.question} text={field.en} lang="en-US"/>
    {field.cues.length>0 && <details className="field-tools"><summary>查看原话线索</summary><p>{field.cues.join('、')}。仅用于提示核实方向。</p></details>}
  </section>;
  if (result && done && !error) return <>{check}
    <AgentCard data={result} articles={articles} trace={origin ? [...steps,origin] : steps} unmatched={warning} token={token} />
    <FollowUp original={input} token={token} title={result.title} brief={result.judgement + ' ' + result.note}
      provisionIds={articles.map(a=>a.id).filter(Boolean)} baseSteps={result.steps}
      baseScripts={result.scriptZh ? [{zh:result.scriptZh,en:result.scriptEn}] : []} />
  </>;
  const shown = preview.split(/\{\s*"/)[0].trim();
  return <>{check}<article className="card ai-card" aria-busy={!done}>
    <p className="card-kicker">{origin || '自由描述'}　{done && mock ? '参考资料模式' : ''}</p>
    <h2>{error ? '暂未生成建议' : done ? '请人工核对' : '正在整理现场信息'}</h2>
    <p role="status" className="check-note">{error || (shown && (done ? shown : '生成中，待复核 · '+shown)) || (done ? '没有收到完整结果。' : steps.at(-1) || '正在连接…')}</p>
    {done && (mock || update) && <div className="local-recheck">
      <label>补充或更正 · 仅查站内资料
        <textarea value={extra} onChange={e=>setExtra(e.target.value)} rows={2} maxLength={600}
        placeholder="例如，对方说护照放在家里，暂时拿不出来" />
      </label>
      <p>补充会结合最初描述和框内文字。更正只看框内的新描述。</p>
      <div className="case-footer">
        <button type="button" disabled={!extra.trim()} onClick={()=>setUpdate({text:extra.trim(),replace:false})}>补充核实</button>
        <button type="button" disabled={!extra.trim()} onClick={()=>setUpdate({text:extra.trim(),replace:true})}>更正重查</button>
      </div>
    </div>}
    {warning.length>0 && <p className="r-warn">未匹配的引用：{warning.join('、')}</p>}
    {articles.length>0 && <details className="field-tools"><summary>查看 {articles.length} 条检索候选</summary>
      {articles.map((a,i)=><div key={i}><p>《{a.law}》{a.num}</p><Evidence article={a}/><p>{a.content}</p></div>)}
    </details>}
    {!done && slow && <p className="check-note">仍在等待服务。可以先打开本地问句，返回查询页后查看进度。</p>}
    <div className="case-footer">
      <button type="button" onClick={onLocal}>查看本地问句</button>
      {done && (!update || error) && <button type="button" onClick={()=>setRound(n=>n+1)}>重新检索</button>}
    </div>
    <p className="risk">本页只作辅助参考，不代表事实认定或处理决定。</p>
  </article></>;
}
