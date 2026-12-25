import { useState } from 'react';
import { REVIEW_CASES } from '../data/review-samples';
import '../review-samples.css';

/** 仅供老师审阅的样例页（#review）。不进入现场问答流程，不改线上题库，不冒充签核。 */
export function ReviewSamples({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(REVIEW_CASES[0].id);
  const active = REVIEW_CASES.find((item) => item.id === open) ?? REVIEW_CASES[0];
  return <div className="rv-shell" role="dialog" aria-label="送审样例">
    <header className="rv-bar">
      <div>
        <b>送审样例</b>
        <span className="rv-badge">未经签核</span>
      </div>
      <p>只供法制、外语与一线民警审阅，不是执法指令，也不代表条文已逐字复核。未接入现场问答流程。</p>
      {onClose && <button type="button" onClick={onClose} aria-label="关闭送审样例">关闭</button>}
    </header>
    <nav className="rv-tabs" aria-label="送审情形">
      {REVIEW_CASES.map((item) => <button key={item.id} type="button" aria-pressed={item.id === open} onClick={() => setOpen(item.id)}>
        {item.title}
      </button>)}
    </nav>
    <main className="rv-body">
      <section className="rv-guards">
        <h2>{active.title} <span className="rv-badge">未经签核</span></h2>
        <ul>{active.guards.map((g) => <li key={g}>{g}</li>)}</ul>
      </section>
      <section className="rv-branches">
        {active.branches.map((b, i) => <article className="rv-card" key={`${b.state}-${i}`}>
          <div className="rv-state" data-state={b.state}>{b.state}</div>
          {b.answer && <div className="rv-answer">
            <span>对方可能的回答（供辨认，民警选定后才算）</span>
            <p>{b.answer.zh}</p>
            <p lang="en">{b.answer.en}</p>
          </div>}
          <div className="rv-officer">
            <span>民警提示 · 内部</span>
            <p>{b.officer}</p>
          </div>
          {b.phrase && <div className="rv-phrase">
            <span>对外单句 · 可上对方屏幕</span>
            <p>{b.phrase.zh}</p>
            <p lang="en">{b.phrase.en}</p>
          </div>}
          {b.pending && <p className="rv-pending">待核：{b.pending}</p>}
        </article>)}
      </section>
      <section className="rv-refs">
        <h3>依据定位与待核</h3>
        <ul>{active.references.map((r) => <li key={r.label}><b>{r.label}</b><span>{r.note}</span></li>)}</ul>
        <p className="rv-note">本页任何一句都不替代法制审核、外语复核或现场指挥；没有签核前不写作结论，不用新条款替代专业判断。</p>
      </section>
    </main>
  </div>;
}
