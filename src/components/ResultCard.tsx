import { useEffect, useState } from 'react';
import type {Provision} from '../data/provisions';
import type { MatchResult } from '../lib/match';
import { generateScripts, type ScriptPair } from '../lib/agent';
import { AnswerOutline, AnswerSection, useAnswerOutline } from './AnswerOutline';
import { FollowUp } from './FollowUp';
import { checks } from '../data/checks';
import { stopSpeaking } from '../lib/speech';
import { CaseBrief } from './CaseBrief';
import { ScriptItem } from './ScriptItem';
import { SpeakBar } from './SpeakBar';

/** 答案卡的二级目录：研判、处置流程、依据默认收起，还需要核实默认展开；现场话术常驻不折叠 */
const SECTIONS = [
  { id: 'answer-ai', title: '研判' },
  { id: 'answer-steps', title: '处置流程' },
  { id: 'answer-laws', title: '依据' },
  { id: 'answer-notes', title: '还需要核实' },
];

const DEFAULT_OPEN: Record<string, boolean> = {
  'answer-ai': false,
  'answer-steps': false,
  'answer-laws': false,
  'answer-notes': true,
};

export function ResultCard({
  result,
  selected,
  configured,
  input,
  token,
}: {
  result: MatchResult;
  selected: boolean;
  configured: boolean;
  input: string;
  token: string;
}) {
  const { item } = result;
  const [choice, setChoice] = useState(0);
  const [summary, setSummary] = useState('');
  const options = checks[item.id];
  const question = options[choice];
  const context = `${selected ? '手选参考情形：' + item.title : '现场描述：' + input}\n核实进度：${question.note}`;
  const [toast, setToast] = useState('');
  const [scripts, setScripts] = useState<ScriptPair[]>([]);
  const [scriptLoading, setScriptLoading] = useState(false);
  const [scriptError, setScriptError] = useState('');
  const [scriptRound, setScriptRound] = useState(0);
  const outline = useAnswerOutline(SECTIONS, DEFAULT_OPEN);

  useEffect(() => {
    setScripts([]);
    setScriptError('');
    if (!scriptRound || !configured) { setScriptLoading(false); return; }

    const ac = new AbortController();
    setScriptLoading(true);
    generateScripts(
      {
        input: context,
        title: item.title,
        brief: item.brief,
        steps: item.steps,
        provisionIds: item.provisionIds,
      },
      token,
      ac.signal,
    )
      .then((list) => {
        if (ac.signal.aborted) return;
        if (list.length) setScripts(list);
        else setScriptError('模型暂时没有生成新话术，已使用标准话术');
      })
      .catch((err) => {
        if (!ac.signal.aborted) {
          setScriptError(err instanceof Error ? err.message : '话术生成失败，已使用标准话术');
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setScriptLoading(false);
      });

    return () => ac.abort();
  }, [item, context, token, scriptRound, configured]);

  // 首句完全来自本地问句。只有进入情形后才需要装载法规，失败时保持沟通可用。
  const [provisions,setProvisions]=useState<Provision[]>([]);
  const [lawError,setLawError]=useState(false);
  const [lawTry,retryLaws]=useState(0);
  useEffect(()=>{
    let active=true;
    setLawError(false);
    void import('../data/provisions').then(({provisionById})=>{
      if(!active)return;
      const rows=item.provisionIds.map(provisionById).filter((row):row is Provision=>Boolean(row));
      setProvisions(rows);setLawError(rows.length!==item.provisionIds.length);
    }).catch(()=>{if(active)setLawError(true)});
    return ()=>{active=false};
  },[item,lawTry]);
  const lawsReady=provisions.length===item.provisionIds.length;

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setToast(label + '已复制');
    } catch {
      setToast('浏览器拒绝了剪贴板权限');
    }
    window.setTimeout(() => setToast(''), 1800);
  }

  const phrases = [question, ...scripts];
  const zh = phrases.map((s) => s.zh).join('\n');
  const en = phrases
    .map((s) => s.en)
    .filter(Boolean)
    .join('\n');

  const fullText = [
    `【${item.title}】`,
    `核实进度：${question.note}`,
    '',
    `${summary ? "AI 生成，需复核" : "参考要点"}：${summary || item.brief}`,
    '',
    '处置流程：',
    ...item.steps.map((step, i) => `${i + 1}. ${step}`),
    '',
    '法律依据：',
    ...provisions.map((p) => `《${p.law}》${p.article}：${p.summary}`),
    '',
    '现场话术：',
    ...phrases.map((s) => [s.zh, s.en].filter(Boolean).join(' / ')),
    '',
    `注意：${item.risk}`,
    `待核实：${item.followUp}`,
  ].join('\n');

  const lawPreview = provisions.length
    ? `《${provisions[0].law}》${provisions[0].article ?? ''}`
    : lawError ? '资料未载入，可继续使用本地问句' : '正在读取本地法规…';
  const regen = (
    <button
      className="r-regen"
      onClick={() => setScriptRound((n) => n + 1)}
      disabled={scriptLoading}
    >
      {scriptLoading ? '按现场生成中…' : scripts.length ? '换一组' : '生成补充话术'}
    </button>
  );

  return (
    <article className="rpage">
      <header className="r-hero field-heading">
        <span className="r-kicker">{selected ? '手动选择' : '示例匹配'}　/　参考预案 · 事实待核实</span>
        <h1>{item.title}</h1>
      </header>
      <section className="r-block field-check">
        <div className="field-label">先核实 <span>本地双语 · 内部</span></div>
        <p className="check-note is-officer" aria-live="polite"><b>民警提示</b>{question.note}</p>
        <ScriptItem key={question.zh} allowTranslate={configured} script={question} token={token} />
        <div className="check-title">对方怎么回答？</div>
        <div className="check-options" role="group" aria-label="核实进度">
          {options.map((q,i) => <button type="button" key={q.label} aria-pressed={choice === i}
            onClick={() => {
              if (choice === i) return;
              stopSpeaking(); setSummary(''); setScripts([]); setScriptRound(0); setChoice(i);
            }}>{q.label}</button>)}
        </div>
        {question.answers?.length ? <div className="field-answers">
          <span>对方可能的说法 · 仅作辨认，选定后才算陈述</span>
          {question.answers.map((a) => <p key={a.zh}><b>{a.zh}</b><em lang="en">{a.en}</em></p>)}
        </div> : null}
        {item.id === 'c-reg' && <a className="field-source" href="https://www.nia.gov.cn/n897453/c1806111/content.html" target="_blank" rel="noreferrer">网上登记说明 · 国家移民管理局 ↗</a>}
      </section>
      <details className="field-tools"><summary>复制与打印</summary>
        <div className="r-actions">
          <button className="r-actions-primary" disabled={!lawsReady} onClick={() => copy(fullText, '完整方案')}>
            复制完整方案
          </button>
          <button onClick={() => copy(zh, '中文话术')}>复制中文话术</button>
          {en && <button onClick={() => copy(en, '英文话术')}>复制英文</button>}
          <button onClick={() => window.print()}>
            打印 / 存为 PDF
          </button>
          {toast && <span className="r-actions-toast">{toast}</span>}
        </div>

      </details>

      <AnswerOutline
        sections={SECTIONS}
        active={outline.active}
        onJump={outline.jump}
      />

      <CaseBrief key={question.zh} onSummary={setSummary} configured={configured}
        item={item}
        input={context}
        token={token}
        sectionId="answer-ai"
        open={outline.open['answer-ai']}
        onToggle={() => outline.toggle('answer-ai')}
      />

      <AnswerSection
        id="answer-steps"
        title="处置流程"
        meta={`${item.steps.length} 步`}
        open={outline.open['answer-steps']}
        onToggle={outline.toggle}
      >
        <ol className="r-steps">
          {item.steps.map((s, i) => (
            <li key={i}>
              <span className="r-step-no">{String(i + 1).padStart(2, '0')}</span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
        <SpeakBar allowTranslate={configured}
          text={item.steps.map((s, i) => `${i + 1}、${s}`).join(' ')}
          token={token} />
      </AnswerSection>

      {configured && <section className="r-block">
        <div className="r-scripts-head">
          <h2>补充话术</h2>
          {regen}
        </div>
        {scriptError && <p className="r-script-note">{scriptError}</p>}
        <div className="r-scripts">
          {scripts.map((s, i) => (
            <ScriptItem key={`${i}-${s.zh}`} script={s} token={token} />
          ))}
        </div>
      </section>}

      <AnswerSection
        id="answer-laws"
        title="依据"
        meta={provisions.length ? `${provisions.length} 条` : undefined}
        open={outline.open['answer-laws']}
        onToggle={outline.toggle}
        preview={lawPreview}
        footer={
          <SpeakBar allowTranslate={configured}
            text={provisions
              .map((p) => `《${p.law}》${p.article}：${p.summary}`)
              .join(' ')}
            token={token} />
        }
      >
        {lawError && <p role="alert">部分法规未载入。<button className="field-source" onClick={()=>retryLaws(n=>n+1)}>重试</button></p>}
        <ul className="r-laws">
          {provisions.map((p) => (
            <li key={p.id}>
              <p className="r-law">
                {p.law}
                {p.article && <span> {p.article}</span>}
              </p>
              <p className="r-topic">
                {p.topic}
                {p.status && <span className="r-status">{p.status}</span>}
              </p>
              <p className="r-sum">摘要　{p.summary}</p>
              {p.text && (
                <details className="r-orig">
                  <summary>查看条文原文</summary>
                  <p>{p.text}</p>
                </details>
              )}
              {p.source && (
                <a className="r-source" href={p.source} target="_blank" rel="noreferrer">
                  查看公布来源 ↗　{p.checkedAt} 核对
                </a>
              )}
            </li>
          ))}
        </ul>
      </AnswerSection>

      <AnswerSection
        id="answer-notes"
        title="还需要核实"
        open={outline.open['answer-notes']}
        onToggle={outline.toggle}
        className="answer-sec--notes"
        footer={
          <SpeakBar allowTranslate={configured}
            text={`注意：${item.risk} 还需要核实：${item.followUp}`}
            token={token} />
        }
      >
        <div className="r-note">
          <b>注意</b>
          <span>{item.risk}</span>
        </div>
        <div className="r-note">
          <b>待核实</b>
          <span>{item.followUp}</span>
        </div>
      </AnswerSection>

      {configured && <FollowUp token={token} title={item.title} original={context}
        brief={summary || item.brief} provisionIds={item.provisionIds}
        progress={question.label} baseScripts={phrases} baseSteps={item.steps} />}
    </article>
  );
}
