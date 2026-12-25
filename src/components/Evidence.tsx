import type { LawArticle } from '../lib/legal';

/** 只展示检索线索。关键词来自词表，扩展词和用户原话分开。 */
export function Evidence({article:a}:{article:LawArticle}) {
  const direct = a.matched?.join('、');
  const expanded = a.expanded?.join('、');
  return <div className="evidence-line">
    <span>{a.origin === 'online' ? '在线检索' : a.origin === 'local' ? '本地资料' : '候选资料'}</span>
    {a.kind && <span>{a.kind==='法条原文' ? a.kind : '办事参考 · 非法条'}{a.checkedAt && ` · ${a.checkedAt} 核对`}</span>}
    {direct && <span>原文命中「{direct}」</span>}
    {expanded && <span>检索扩展「{expanded}」</span>}
    {a.origin === 'local' && !direct && !expanded && <span>文本相近</span>}
    {a.source && /^https?:\/\//i.test(a.source) && <a target="_blank" rel="noreferrer" href={a.source}>查看来源 ↗</a>}
  </div>;
}
