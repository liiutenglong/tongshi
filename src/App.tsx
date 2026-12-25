import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BootSplash } from './components/BootSplash';
import { logoutAccount } from './lib/account';
import { Backdrop, loadBackdrop, PHOTOS, saveBackdrop, type BackdropSetting } from './components/Backdrop';
import { clearSession, loadSession, saveSession, AUTH_EXPIRED_EVENT, type Session } from './lib/session';
import { watchConnection, type Network } from './lib/connection';
import { prepareOffline } from './lib/offline';

const Login = lazy(() => import('./components/Login').then(m => ({default:m.Login})));
const Workbench = lazy(() => import('./components/Workbench').then(m => ({default:m.Workbench})));
const OfflineDesk = lazy(() => import('./components/OfflineDesk').then(m => ({default:m.OfflineDesk})));
const SpeedPanel = lazy(() => import('./components/SpeedPanel').catch(() => ({default:()=> <></>})));
// 送审样例页：#review 直接打开，只给老师看，不进入现场流程。
const ReviewSamples = lazy(() => import('./components/ReviewSamples').then(m => ({default:m.ReviewSamples})));

/** 开机层完整看过的记录（时间戳）。24 小时内再进直接跳过，别让人每次都等一遍运镜。 */
const BOOT_KEY = 'tongshi.booted';
const BOOT_TTL_MS = 24 * 60 * 60 * 1000;

function bootedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(BOOT_KEY) || 0);
    return at > 0 && Date.now() - at < BOOT_TTL_MS;
  } catch {
    return false;
  }
}

function markBooted() {
  try {
    localStorage.setItem(BOOT_KEY, String(Date.now()));
  } catch {
    // 隐私模式写不进去就每次都放，不影响功能
  }
}

// 放在 Suspense 内部。分包下载完成并提交布局后才允许开场收束。
function PageMounted({onReady}: {onReady:()=>void}) {
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(onReady);
    return () => cancelAnimationFrame(frame);
  }, [onReady]);
  return null;
}

class PageBoundary extends Component<{children: ReactNode; onFailed:()=>void; alternative?:()=>void}, {failed:boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  componentDidCatch() { this.props.onFailed(); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="page-retry" role="alert"><p>页面资源未能载入，请联网后重试。</p>
      {this.props.alternative && <button type="button" onClick={this.props.alternative}>打开离线工作台</button>}
      <button type="button" onClick={()=>location.reload()}>重新加载</button></section>;
  }
}

interface SiteProps {
  server: Network; offlineReady: boolean; onOffline:()=>void; active:boolean;
}

// 断网重开时不挂载这个组件，不读取账号、头像或自定义背景。
function Site({server,offlineReady,onOffline,active}:SiteProps) {
  const [session, setSession] = useState<Session | null>(loadSession);
  const [backdrop, setBackdrop] = useState<BackdropSetting>(loadBackdrop);
  const [notice, setNotice] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    const expired = () => {
      clearSession(); setSession(null); setNotice('登录已过期，请重新登录后继续追问');
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, expired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
  }, []);
  function handleSession(next: Session) {
    setNotice(''); saveSession(next); setSession(next);
  }
  function handleLogout() {
    if (session?.token) void logoutAccount(session.token);
    clearSession(); setSession(null);
  }
  function changeBackdrop(next: BackdropSetting) {
    setSaveFailed(!saveBackdrop(next)); setBackdrop(next);
  }
  // 把当前场景挂到 <html> 上，CSS 据此决定高光从哪个方向打过来
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.bg = backdrop.kind;

    const photo = PHOTOS[backdrop.photo ?? 0];
    if (backdrop.kind === 'photo' && photo) {
      root.style.setProperty('--light-x', photo.light.x);
      root.style.setProperty('--light-y', photo.light.y);
      root.style.setProperty('--light-rgb', photo.light.rgb);
    } else {
      ['--light-x', '--light-y', '--light-rgb'].forEach((k) => root.style.removeProperty(k));
    }
  }, [backdrop]);

  return <>
    {active && <><Backdrop setting={backdrop}/><div className="aurora is-dim" aria-hidden="true">
      <span className="a1"/><span className="a2"/><span className="a3"/></div></>}
    {saveFailed && <button className="toast" onClick={()=>setSaveFailed(false)}>背景仅本次生效，请检查设备存储空间。</button>}
    {session ? <Workbench key={session.user.badge} session={session} onSession={handleSession} onLogout={handleLogout}
      backdrop={backdrop} onBackdrop={changeBackdrop} onOffline={onOffline} offlineReady={offlineReady}
      network={server} visible={active}/>
      : <Login onLogin={handleSession} notice={notice} server={server} onOffline={onOffline} offlineReady={offlineReady}/>}
  </>;
}

export default function App() {
  const [offline, setOffline] = useState(()=>navigator.onLine===false);
  const [siteOpened, setSiteOpened] = useState(!offline);
  const [booting, setBooting] = useState(()=>!offline && !bootedRecently());
  const [ready, setReady] = useState(false);
  const [timing, setTiming] = useState(false);
  const [review, setReview] = useState(()=>location.hash==='#review');
  const [slow, setSlow] = useState(false);
  const [cached, setCached] = useState(false);
  const [server, setServer] = useState<Network>(offline?'offline':'checking');
  const unavailable = server === 'down' || server === 'offline';
  const scroll = useRef(0);
  const touched=useRef(false);
  useEffect(()=>{
    const events=['input','keydown','pointerdown'];
    const clear=()=>{for(const name of events)window.removeEventListener(name,touch,true)};
    const touch=()=>{touched.current=true;clear()};
    for (const name of events) window.addEventListener(name,touch,true);
    return clear;
  },[]);
  useEffect(()=>{
    // 设备可能仍连接着无线局域网。服务不可达且用户并未操作时，自动打开已核对完毕的离线入口。
    if (!offline && cached && unavailable && !touched.current) {
      setBooting(false);setOffline(true);
    }
  },[unavailable,offline,cached]);
  const pageReady=useCallback(()=>setReady(true),[]);
  useEffect(()=>{
    const sync=()=>setReview(location.hash==='#review');
    window.addEventListener('hashchange',sync);
    return ()=>window.removeEventListener('hashchange',sync);
  },[]);
  // 只保留本页的匿名时间点，供真机验收。不开网络请求，不记录输入或身份。
  useLayoutEffect(()=>{if(ready)performance.mark?.('tongshi:page-ready')},[ready]);
  useLayoutEffect(()=>{
    if(!ready || booting)return;
    const toggle=()=>setTiming(location.hash==='#speed');
    // 恢复 RC4 原口径：只在开场卸载后的第一帧打标记，不用定时器替代 rAF，不得早报。
    // 无头环境若 rAF 被饿死，那是测量环境问题，由 harness 侧补帧，不改这里的口径。
    const id=requestAnimationFrame(()=>{performance.mark?.('tongshi:interactive');toggle()});
    window.addEventListener('hashchange',toggle);
    return ()=>{cancelAnimationFrame(id);window.removeEventListener('hashchange',toggle)};
  },[ready,booting]);
  useEffect(()=>{if(cached)performance.mark?.('tongshi:offline-ready')},[cached]);
  const failed=useCallback(()=>setBooting(false),[]);
  const finish=useCallback(()=>{setBooting(false);markBooted()},[]);
  function enterDesk() {
    scroll.current=window.scrollY;
    window.dispatchEvent(new Event('tongshi:cancel-recording'));
    setBooting(false); setOffline(true);
    requestAnimationFrame(()=>window.scrollTo({top:0,behavior:'instant'}));
  }
  function leaveDesk() {
    touched.current=true;
    setSiteOpened(true); setOffline(false);
    requestAnimationFrame(()=>window.scrollTo({top:scroll.current,behavior:'instant'}));
  }
  useEffect(()=>{
    if (ready) return;
    const timer=window.setTimeout(()=>{setSlow(true);setBooting(false)},7500);
    return ()=>clearTimeout(timer);
  },[ready]);
  useEffect(()=>{
    if (!ready && !slow) return;
    return prepareOffline(setCached);
  },[ready,slow]);
  useEffect(() => watchConnection(setServer), []);
  return <>
    <div className={`app-shell${booting?'':' is-live'}`} inert={booting || undefined} aria-hidden={booting || undefined}>
      {siteOpened && <div className="site-content" hidden={offline} inert={offline || undefined}>
        <PageBoundary onFailed={failed} alternative={enterDesk}>
          <Suspense fallback={<div className="page-retry" role="status">{slow ? <><p>网络较慢，仍在加载。</p>
            <button type="button" onClick={enterDesk}>打开离线工作台</button><button type="button" onClick={()=>location.reload()}>重新加载</button></> : '正在打开通事…'}</div>}>
            <Site server={server} offlineReady={cached} onOffline={enterDesk} active={!offline}/>
            <PageMounted onReady={pageReady}/>
          </Suspense>
        </PageBoundary>
      </div>}
      {offline && <PageBoundary onFailed={failed}>
        <Suspense fallback={<div className="page-retry" role="status">正在打开本地问句…</div>}>
          <OfflineDesk online={siteOpened || server !== 'offline'} onExit={leaveDesk} disconnected={unavailable}/>
          <PageMounted onReady={pageReady}/>
        </Suspense>
      </PageBoundary>}
    </div>
    {timing && <Suspense fallback={null}><SpeedPanel /></Suspense>}
    {booting && <BootSplash ready={ready} onFinish={finish}/>}
    {review && <Suspense fallback={null}><ReviewSamples onClose={()=>{location.hash='';setReview(false)}} /></Suspense>}
  </>;
}
