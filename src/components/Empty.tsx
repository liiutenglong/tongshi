import { CASES } from '../data/cases';
import { loadRecent } from '../lib/history';

export function Empty({ onPick, onCase }: { onPick: (text: string) => void; onCase: (text:string,id:string) => void }) {
  const recent = loadRecent();

  return <div className="empty">
    <h2>现场先问哪一句？</h2>
    <p>选择情形，直接查看中英问句。根据对方回答切换下一句。</p>
    <div className="quick-cases is-compact" role="group" aria-label="五类现场情形，一键出问句">
      {CASES.map((item)=> <button key={item.id} type="button" onClick={()=>onCase(item.scene,item.id)}>
        <b>{item.title}</b>
      </button>)}
    </div>
    {recent.length > 0 && <div className="empty-recent">
      <span className="label">本次登录保存的描述</span>
      {recent.map(r => <button key={r.at} className="recent-item" onClick={() => onPick(r.text)}>
        <span className="recent-title">{r.title}</span><span className="recent-text">{r.text}</span>
      </button>)}
    </div>}
  </div>;
}
