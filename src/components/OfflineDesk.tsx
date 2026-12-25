import { useRef, useState, useLayoutEffect } from 'react';
import { checks } from '../data/checks';
import statutes from '../data/statutes.json';
import { BrandMarkIcon } from './BrandMarkIcon';
import { ShowPhrase } from './ShowPhrase';
import '../offline-desk.css';

const paths = {
  home: 'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
  id: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z M10.5 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM5 16q3.5-4 7 0m3-6h4m-4 4h3',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18m-13 5 2.5 2.5L16 13',
  work: 'M4 7h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V9q0-2 2-2Zm4 0V5q0-2 2-2h4q2 0 2 2v2M2 11q10 5 20 0m-10 2v3',
  help: 'M12 3 3.5 6v5q0 7 8.5 11 8.5-4 8.5-11V6ZM8 12h8m-4-4v8',
  chat: 'M6 18 2 21V6q0-3 3-3h11q3 0 3 3v6q0 3-3 3H9l-3 3ZM7 8h7m-7 3h4m1 8h6l4 3V10',
  book: 'M12 6Q8 3 2 5v14q5-2 10 1 5-3 10-1V5q-6-2-10 1v14',
  lock: 'M7 10V7a5 5 0 1 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm6 4v3',
  offline: 'M3 3l18 18M2 8q1-1 3-1.8M9 5q7-2 13 3M5 12q2-2 5-2.2m5 .2 4 2M8.5 16q3.5-3 7 0M12 20h.01',
  exit: 'M20 12H4m7-7-7 7 7 7',
  reset: 'M3 4v6h6M3 10a9 9 0 1 1 2 8',
  check: 'm5 12 5 5 9-10',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  clear: 'm6 6 12 12M18 6 6 18',
  down: 'm6 9 6 6 6-6',
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="od-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

// 只取公开问句，不引入情形库或传递核实备注。
const topics = ([
  ['c-reg', '住宿登记', 'home'],
  ['c-id', '身份证件', 'id'],
  ['c-overstay', '停留期限', 'calendar'],
  ['c-work', '工作情况', 'work'],
  ['c-dispute', '纠纷求助', 'help'],
] as const).map(([id, title, icon]) => ({
  id, title, icon,
  items: (checks[id] ?? []).filter(q => q?.en?.trim() && q.zh?.trim())
    .map(({ label, zh, en }) => ({ label, zh, en })),
})).filter(topic => topic.items.length);
const total = topics.reduce((sum, topic) => sum + topic.items.length, 0);

function Questions({ seedTopic = 0, seedAnswer = 0, onTopic, onAnswer }: {
  seedTopic?: number; seedAnswer?: number;
  onTopic?: (index: number) => void; onAnswer?: (index: number) => void;
} = {}) {
  // 组件内保留一份状态，交给上层做跨页签的种子值：切到法规资料再回来按种子恢复，
  // 单独渲染时（测试/复用）也能自己工作。
  const [current, setCurrent] = useState(seedTopic);
  const [answer, setAnswer] = useState(seedAnswer);
  const start = useRef<HTMLButtonElement>(null);
  // 返回核实时沿用上一次选择，换情形或结束时才重置。
  const topic = topics[current];
  if (!topic) return <p className="od-panel od-empty">本地暂无可用的双语问句。</p>;
  const safeAnswer = answer < topic.items.length ? answer : 0;
  const phrase = topic.items[safeAnswer];
  const display = { source: phrase.zh, text: phrase.en, lang: 'en-US', offline: true };

  const selected=useRef(false);
  useLayoutEffect(()=>{
    if (selected.current) {performance.mark?.('tongshi:question-ready');selected.current=false}
  },[current,answer]);
  function choose(index: number, measuring=true) {
    if (measuring && (current!==index || answer!==0)) {
      performance.mark?.('tongshi:query'); selected.current=true;
    }
    setCurrent(index);
    setAnswer(0);
    onTopic?.(index);
    onAnswer?.(0);
  }

  return <div className="od-questions">
    <section className="od-panel od-topics" aria-label="选择情形">
      <div className="od-line"><h2>选择情形</h2><span>{topics.length} 类 · {total} 组问句</span></div>
      <div className="od-topic-list" role="group" aria-label="核实情形">
        {topics.map(({ id, icon, title, items }, i) => <button type="button" key={id}
          ref={i === 0 ? start : undefined} aria-pressed={current === i} onClick={() => choose(i)}>
          <Icon name={icon} />{title}<span>{items.length} 组</span>
        </button>)}
      </div>
    </section>
    <section className="od-panel od-conversation" aria-label="双语核实问句">
      <div className="od-line od-heading">
        <h2>{topic.title}</h2>
        <button className="od-reset" type="button" onClick={() => { choose(0,false); start.current?.focus(); }}>
          <Icon name="reset" />结束并重置
        </button>
      </div>
      <div className="od-phrase" aria-live="polite" aria-atomic="true">
        <p lang="en">{phrase.en}</p>
        <p lang="zh-CN">{phrase.zh}</p>
      </div>
      <div className="od-display">
        <ShowPhrase {...display} />
      </div>
      <div className="od-line"><h3>对方怎么回答？</h3><span>选择后切换问句</span></div>
      <div className="od-answers" role="group" aria-label="对方的回答">
        {topic.items.map(({ label, zh }, i) => <button key={zh} type="button" aria-pressed={answer === i}
          onClick={() => { setAnswer(i); onAnswer?.(i); }}>
          <span aria-hidden="true">{answer === i && <Icon name="check" />}</span>{label || `问句 ${i + 1}`}
        </button>)}
      </div>
    </section>
  </div>;
}

// 来源按纯文本展示。旧版条目可能没有日期、来源名称或复核标记。
function sourceLabel(source: string) {
  if (!/^https?:/i.test(source)) return source;
  try { return new URL(source).hostname; } catch { return ''; }
}

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[《》]/g, '');
}

// 支持用“39”或“第39条”检索“第三十九条”，包括多条合并的条目。
function numericArticles(article: string) {
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  return article.replace(/第([零一二三四五六七八九十百千]+)条/g, (_, digits: string) => {
    let sum = 0, digit = 0;
    for (const char of digits) {
      if (units[char]) {
        sum += (digit || 1) * units[char];
        digit = 0;
      } else digit = '零一二三四五六七八九'.indexOf(char);
    }
    return `第${sum + digit}条`;
  });
}

function readArticle(row: Record<string, unknown>) {
  const field = (key: string) => typeof row[key] === 'string' ? row[key].trim() : '';
  const law = field('law');
  const article = field('article');
  const topic = field('topic');
  const summary = field('gist') || field('summary');
  const source = field('sourceName') || sourceLabel(field('source') || field('sourceUrl'));
  const reviewed = field('reviewedAt') || field('verifiedAt') || field('checkedAt') || field('reviewDate');
  const date = reviewed || field('updatedAt') || field('sourceDate') || field('date') || field('effectiveDate');
  const keywords = Array.isArray(row.keywords) ? row.keywords.join(' ') : '';
  const text=field('text');
  const guidance=field('status').includes('办事参考');
  const version=field('version');
  const search = normalize([law, article, numericArticles(article), topic, summary, keywords, source, text].join(' '));
  const old=Boolean(reviewed && Date.now()-Date.parse(reviewed)>90*86400000);
  return { law, article, topic, summary, source, date, search, text, guidance, version, old,
    dateLabel: reviewed ? '核对日期' : date && date === field('effectiveDate') ? '施行日期' : '资料日期',
    pending: !reviewed || !source || !law || !article || !summary || row.needsReview === true ||
      /待|未核|pending/i.test(field('reviewStatus') + field('status') + reviewed) };
}

const articles = statutes
  .filter((row: Record<string, unknown>) => row && row.public !== false && row.internal !== true &&
    (!row.visibility || row.visibility === 'public'))
  .map(readArticle);
const laws = Array.from(new Set(articles.map(item => item.law).filter(Boolean)));

function Library() {
  const [query, setQuery] = useState('');
  const [law, setLaw] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const terms = normalize(query).trim().split(/\s+/);
  const results = articles.filter(item => (!law || law === item.law) && terms.every(term => {
    if (/^第?\d+条?$/.test(term)) {
      const number=term.replace(/\D/g,'');
      return numericArticles(item.article).includes(`第${number}条`);
    }
    return item.search.includes(term);
  }));

  return <section className="od-panel od-library" aria-label="本地法规资料">
    <div className="od-filters">
      <div className="od-search">
        <Icon name="search" />
        <input type="search" aria-label="搜索本地法规" placeholder="搜索法名、条号或关键词" autoComplete="off"
          spellCheck={false} ref={input} value={query} onChange={e => setQuery(e.target.value)} />
        {query && <button type="button" aria-label="清空搜索" onClick={() => { setQuery(''); input.current?.focus(); }}>
          <Icon name="clear" />
        </button>}
      </div>
      <div className="od-filter">
        <select aria-label="按法规筛选" value={law} onChange={e => setLaw(e.target.value)}>
          <option value="">全部法规</option>
          {laws.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <Icon name="down" />
      </div>
    </div>
    <div className="od-result-line">
      <strong role="status">{law || query.trim() ? `找到 ${results.length} 条` : `本地共 ${articles.length} 条`}</strong>
      <span>仅供查阅，请核对最新官方原文。</span>
    </div>
    <div className="od-results">
      {results.map((item, index) => <article className="od-entry" key={`${item.law}-${item.article}-${index}`}>
        <div className="od-entry-title">
          <h2>{item.topic || item.law || '法规资料'}</h2>
          <span>{item.pending || item.old ? '待复核' : item.guidance ? '办事参考' : '摘要'}</span>
        </div>
        <p className="od-citation">{item.law ? `《${item.law}》` : '法名待补充'} <b>{item.article || '条号待补充'}</b></p>
        <p className="od-summary">{item.summary ? `摘要　${item.summary}` : '摘要待补充，请核对官方原文。'}</p>
        {item.guidance && <p className="od-warning">办事参考，不作处罚依据。</p>}
        {item.old && <p className="od-warning">上次核对已超过 90 天，请联网复核最新版本。</p>}
        {item.text && <details className="od-body"><summary>{item.guidance ? '查看收录内容' : '查看收录原文'}　{item.version}</summary>
          <p>{item.text}</p></details>}
        <footer><span>来源　{item.source || '待补充'}</span><span>{item.dateLabel}　{item.date || '待复核'}</span></footer>
      </article>)}
    </div>
    {!results.length && <div className="od-empty">
      <p>{articles.length ? '没有匹配的法规资料' : '本地暂无公开法规资料'}</p>
      {(query || law) && <button type="button" onClick={() => { setQuery(''); setLaw(''); input.current?.focus(); }}>清除搜索与筛选</button>}
    </div>}
  </section>;
}

export function OfflineDesk({ onExit, online, disconnected=false }: { onExit: () => void; online: boolean; disconnected?:boolean }) {
  const [library, setLibrary] = useState(false);
  // 情形与回答分支放在这一层：切到「法规资料」再回来不丢；结束重置回到初始；退出即卸载清空，不写本地存储。
  const [topic, setTopic] = useState(0);
  const [answer, setAnswer] = useState(0);
  return <main className="od-desk">
    <header className="od-bar">
      <div className="od-brand"><BrandMarkIcon className="od-mark" />通事<small>TONGSHI</small></div>
      <h1>离线工作台</h1>
      {online ? <button type="button" className="od-exit" onClick={onExit}><Icon name="exit" />{disconnected ? '返回原页' : '返回网站'}</button>
        : <span className="od-status"><Icon name="offline" />当前离线</span>}
    </header>
    <div className="od-shell">
      <nav className="od-modes" aria-label="离线工具">
        <button type="button" aria-pressed={!library} onClick={() => setLibrary(false)}><Icon name="chat" />核实问句</button>
        <button type="button" aria-pressed={library} onClick={() => setLibrary(true)}><Icon name="book" />法规资料</button>
      </nav>
      <div className="od-privacy"><Icon name="lock" />{disconnected ? '服务未连接 · ' : ''}仅用本地公开资料 · 不保存记录</div>
      <div className="od-content">{library ? <Library /> : <Questions seedTopic={topic} seedAnswer={answer} onTopic={setTopic} onAnswer={setAnswer} />}</div>
    </div>
  </main>;
}
