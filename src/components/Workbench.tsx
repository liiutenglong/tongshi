import { lazy, Suspense, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import { CASES } from '../data/cases';
import { resolvePreset } from '../lib/match';
import { clearRecent, pushRecent } from '../lib/history';
import type { Session } from '../lib/session';
import { Empty } from './Empty';
import { ResultCard } from './ResultCard';
import { AiFallback } from './AiFallback';
import { stopSpeaking } from '../lib/speech';
import { Translator } from './Translator';
import { isEnterSend, loadEnterSend, onPrefsChange } from '../lib/prefs';
import { appendVoiceText, voiceReviewHint, useVoiceInput } from '../lib/voiceInput';

import type { BackdropSetting } from './Backdrop';
import { Dock, type TabKey } from './Dock';
import { GlassCompanion } from './GlassCompanion';
import { EdgeBlur } from './EdgeBlur';
import { TopBar } from './TopBar';
import type { Network } from '../lib/connection';
import { VoiceWave } from './VoiceWave';

import { getAgentConfig } from '../lib/agent';

const CaseLibrary=lazy(()=>import('./Views').then(m=>({default:m.CaseLibrary})));
const HistoryView=lazy(()=>import('./Views').then(m=>({default:m.HistoryView})));
const Profile=lazy(()=>import('./Views').then(m=>({default:m.Profile})));

export function Workbench({
  session,
  onSession,
  onLogout,
  backdrop,
  onBackdrop, onOffline, offlineReady, network, visible,
}: {
  onOffline:()=>void; offlineReady:boolean; network:Network; visible:boolean;
  session: Session;
  onSession: (s: Session) => void;
  onLogout: () => void;
  backdrop: BackdropSetting;
  onBackdrop: (s: BackdropSetting) => void;
}) {
  const [tab, setTab] = useState<TabKey>('query');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [homeKey, setHomeKey] = useState(0);
  const disconnected = network === 'down' || network === 'offline';
  const [revision, setRevision] = useState(0);
  const [agentSetupSignal, setAgentSetupSignal] = useState(0);
  const [agentConfigured, setAgentConfigured] = useState<boolean | null>(null);
  const [enterSend, setEnterSend] = useState(loadEnterSend);
  // 快捷卡/情形库一点即出结果，3 秒内可撤销（回到输入态、清掉刚出的结果）
  const [undo, setUndo] = useState<{ text: string; prevInput: string } | null>(null);
  const undoTimer = useRef<number | null>(null);

  useEffect(() => onPrefsChange(() => setEnterSend(loadEnterSend())), []);

  useEffect(
    () => () => {
      clearRecent();
      stopSpeaking();
      if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    },
    [],
  );

  // 未配置模型时保留本地预案入口。
  useEffect(() => {
    let alive = true;
    getAgentConfig(session.token)
      .then((view) => {
        if (!alive) return;
        setAgentConfigured(Boolean(view.active.configured));

      })
      .catch(() => {
        if (alive) setAgentConfigured(false);
      });
    return () => {
      alive = false;
    };
  }, [session.token, session.user.badge]);

  // 跳转信号只负责这一次展开；1.5s 后复位，之后重新进「我的」不会又被强制展开。
  useEffect(() => {
    if (!agentSetupSignal) return;
    const id = window.setTimeout(() => setAgentSetupSignal(0), 1500);
    return () => window.clearTimeout(id);
  }, [agentSetupSignal]);
  const resultRef = useRef<HTMLElement>(null);
  const voice = useVoiceInput({
    token: session.token,
    onText: (text) => setInput((v) => appendVoiceText(v, text)),
  });

  const active = useMemo(() => query ? resolvePreset(query, CASES, activeId) : undefined, [query, activeId]);
  const scrollY = useRef(0);
  function switchTab(next: TabKey) {
    if (next === tab) return;
    if (tab === 'query') {
      scrollY.current = window.scrollY;
      stopSpeaking();
      window.dispatchEvent(new Event('tongshi:cancel-recording'));
    }
    setTab(next);
    window.requestAnimationFrame(() => window.scrollTo({top: next === 'query' ? scrollY.current : 0, behavior:'instant'}));
  }

  function clearUndo() {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    setUndo(null);
  }

  function flash(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2000);
  }

  useLayoutEffect(()=>{
    if(!query)return;
    if(active)performance.mark?.('tongshi:question-ready');
    // 手机：只把结果顶到顶栏下方，已经在视野里就不再整体跳页；跳完仍能往上滑回输入区。
    if(window.innerWidth<1000){
      const el=resultRef.current;
      if(el){
        const top=el.getBoundingClientRect().top;
        const target=Math.max(0,window.scrollY+top-88);
        if(Math.abs(target-window.scrollY)>24) window.scrollTo({top:target,behavior:'instant'});
      }
    }
    else window.scrollTo({top:0,behavior:'instant'});
  },[query,revision]);
  useEffect(()=>{if(!visible || disconnected)stopSpeaking()},[visible,disconnected]);

  /** 真正的提交动作：所有入口最后都走这里，保证「点一下 = 出结果」是同一套口径 */
  function runQuery(text: string, selectedId?: string) {
    clearUndo();
    stopSpeaking();
    window.dispatchEvent(new Event('tongshi:cancel-recording'));
    performance.mark?.('tongshi:query');
    setQuery(text.trim());
    setActiveId(selectedId ?? null);
    setRevision(n => n + 1);

  }

  /** 输入框提交（按钮 / Enter / Ctrl+Enter） */
  function analyse() {
    if (voice.recording || voice.busy) return;
    if (input.trim().length < 4) {
      flash('请先描述现场情况，至少输入一句话');
      return;
    }
    runQuery(input);
  }

  /** 快捷卡 / 情形库：点一次就填好并直接出结果，再给 3 秒撤销 */
  function pickRun(text: string, id?: string) {
    setInput(text);
    setTab('query');
    runQuery(text, id);
    setUndo({ text, prevInput: input });
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setUndo(null), 3000);
  }

  /** 撤销：回到输入态，清掉刚出的结果，恢复点选前的输入 */
  function undoPick() {
    if (!undo) return;
    clearUndo();
    stopSpeaking();
    window.dispatchEvent(new Event('tongshi:cancel-recording'));
    setQuery('');
    setRevision(n => n + 1);
    setActiveId(null);
    setInput(undo.prevInput);
    setTab('query');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function reset() {
    window.scrollTo({top:0,behavior:'instant'});
    clearUndo();
    stopSpeaking();
    window.dispatchEvent(new Event('tongshi:cancel-recording'));
    setQuery('');
    setRevision(n => n + 1);
    setActiveId(null);
    setInput('');
    // 从结果返回输入时把焦点放回输入框，直接就能接着打字
    requestAnimationFrame(()=>document.querySelector<HTMLElement>('.compose textarea')?.focus());
  }

  function openAgentSetup() {
    switchTab('profile');
    setAgentSetupSignal((n) => n + 1);
  }

  function goHome() {
    setTab('query');
    reset();
    setToast('');
    // 重建查询主区，连同翻译器、追问和本地临时状态一起回到初始页
    setHomeKey((k) => k + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** 只填进输入框、不提交（历史记录、「最近处置」用，保持原来的两步操作） */
  function pickFill(text: string) {
    setInput(text);
    clearUndo();
    stopSpeaking();
    window.dispatchEvent(new Event('tongshi:cancel-recording'));
    setQuery('');
    setRevision(n => n + 1);
    setActiveId(null);
    setTab('query');
    requestAnimationFrame(()=>document.querySelector<HTMLElement>('.compose textarea')?.focus());
  }

  return (
    <div className="app">
      <TopBar user={session.user} onHome={goHome} onOffline={onOffline}
        network={network} offlineReady={offlineReady} visible={visible} />

        <main hidden={tab !== 'query'} key={homeKey} className={`work${query ? '' : ' is-idle'}`}>
          <section className="compose">
            <h2>{agentConfigured === true ? 'AI 现场研判' : '描述现场情况'}</h2>
            <p className="hint-line">
              请描述现场情况，不要填写真实姓名、证件号或联系方式。
            </p>

            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (isEnterSend(e, enterSend)) {
                  e.preventDefault();
                  analyse();
                }
              }}
              placeholder={
                voice.recording
                  ? '正在听…'
                  : '例如：小区门口一个外国人拿不出护照，只会说英语……'
              }
              maxLength={1000}
              aria-label="现场描述"
              rows={5}
              spellCheck={false}
            />

            <div className="compose-actions">
              <button
                type="button"
                className={`mic${voice.recording ? ' is-rec' : ''}`}
                onClick={()=>{stopSpeaking(); void voice.start()}}
                disabled={voice.busy || document.documentElement.dataset.lab==='text' || (!voice.supported && !voice.recording)}
              >
                {voice.busy ? (
                  '识别中…'
                ) : voice.recording ? (
                  <>
                    <VoiceWave levels={voice.levels} />
                    <span>停止</span>
                  </>
                ) : (
                  '语音输入'
                )}
              </button>
              <button className="primary" disabled={voice.recording || voice.busy} onClick={analyse}>
                查看辅助建议
              </button>
              {query && (
                <button className="ghost-btn new-case" onClick={reset}>
                  + 新情形
                </button>
              )}
            </div>
            {(voice.error ||
              (voice.supported && voice.language) ||
              !voice.supported) && (
              <p className="mic-hint" role="status">
                {voice.error ||
                  (voice.language
                    ? voiceReviewHint(input, voice.language)
                    : '当前浏览器不支持录音，请用文字输入')}
              </p>
            )}
            <p className="kbd-tip">
              {enterSend ? 'Enter 提交 · Shift + Enter 换行' : 'Ctrl + Enter 提交'}
            </p>

            {agentConfigured === false && <p className="offline-label">{document.documentElement.dataset.lab
              ? `本机测试站 · ${document.documentElement.dataset.lab==='voice'?'已连接本机语音。':'可输入文字或选择情形。'}在线模型、翻译和播报已关闭。`
              : <>本地模式可查看预案与中英问句。自由翻译与追问需配置模型。<button onClick={openAgentSetup}>设置 AI</button></>}</p>}
            {agentConfigured === true && <Translator key={revision} token={session.token} />}
          </section>

          <section className="result" ref={resultRef}>
            {!query && <Empty onPick={pickFill} onCase={pickRun} />}

            {query && !active && <AiFallback key={revision} onLocal={() => switchTab('cases')} input={query} token={session.token} />}

            {query && active && (
              <ResultCard key={revision} result={active} selected={Boolean(activeId)} input={query}
                token={session.token} configured={agentConfigured === true} />
            )}
            {query && <div className="case-footer">
              <button type="button" onClick={() => {
                clearUndo();
                pushRecent(query, active?.item.title ?? '自由描述');
                flash('已暂存本次描述，刷新或退出后清空');
              }}>暂存描述</button>
              <button type="button" onClick={goHome}>结束并新建</button>
            </div>}
          </section>
        </main>

      <Suspense fallback={<div role="status" className="page-loading">正在加载…</div>}>
      {tab === 'cases' && (
        <main className="work single">
          <CaseLibrary onPick={pickRun} />
        </main>
      )}

      {tab === 'history' && (
        <main className="work single">
          <HistoryView onPick={pickFill} />
        </main>
      )}

      {tab === 'profile' && (
        <main className="work single">
          <Profile
            session={session}
            onSession={onSession}
            onLogout={onLogout}
            backdrop={backdrop}
            onBackdrop={onBackdrop}
            agentSetupSignal={agentSetupSignal}
            agentUnconfigured={agentConfigured === false}
            onAgentConfiguredChange={setAgentConfigured}
          />
        </main>
      )}



      </Suspense>
      {visible && <EdgeBlur />}
      {visible && tab === 'query' && !query && <GlassCompanion />}

      {visible && <Dock
        value={tab}
        onChange={switchTab}
        backdrop={backdrop}
        profileBadge={agentConfigured === false ? 1 : 0}
      />}

      {undo && tab === 'query' && (
        <div className="undo-bar" role="status" aria-live="polite">
          <span>已打开参考预案</span>
          <button type="button" onClick={undoPick}>
            撤销
          </button>
          <i className="undo-bar-timer" aria-hidden="true" />
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
