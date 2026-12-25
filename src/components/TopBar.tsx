import { useLayoutEffect, useRef, useState } from 'react';
import type { User } from '../lib/session';
import type { Network } from '../lib/connection';
import { BrandMarkIcon } from './BrandMarkIcon';

interface Props {
  user: Pick<User, 'name' | 'unit'>;
  onHome: () => void;
  onOffline: () => void;
  offlineReady: boolean;
  network: Network;
  visible: boolean;
}

const statusText: Record<Network, string> = {
  checking: '', up: '', slow: '正在重连', down: '服务未连接', offline: '未联网',
};

/** 顶部的 8 像素完全离开视口后才遮住从下方滑过的正文。 */
export function TopBar({user, onHome, onOffline, offlineReady, network, visible}: Props) {
  const origin = useRef<HTMLSpanElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [bounce, setBounce] = useState(false);
  useLayoutEffect(() => {
    const point = origin.current;
    if (!visible || !point) return;
    const sync = () => setScrolled(window.scrollY > 8);
    sync();
    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(entries => {
        setScrolled(!entries[entries.length - 1].isIntersecting);
      });
      observer.observe(point);
      return () => observer.disconnect();
    }
    window.addEventListener('scroll', sync, { passive: true });
    return () => window.removeEventListener('scroll', sync);
  }, [visible]);

  const status = statusText[network];
  const warning = network === 'down' || network === 'offline';
  const hint = offlineReady ? '离线资料已备妥，断网后可从原网址重开' : '离线资料尚未备妥，请联网完成准备';
  return <>
    <span ref={origin} className="top-origin" aria-hidden="true" />
    <header className={scrolled ? 'top is-scrolled' : 'top'} data-network={network}>
      <button type="button" className={bounce ? 'brand is-bouncing' : 'brand'}
        onClick={() => { setBounce(true); onHome(); }}
        onAnimationEnd={e => { if (e.target === e.currentTarget) setBounce(false); }}
        aria-label="回到通事首页">
        <span className="brand-logo"><BrandMarkIcon /></span>
        <span className="brand-word"><span className="mark">通事</span><span className="latin">TONGSHI</span></span>
      </button>
      <span className="sub">涉外执法现场辅助</span>
      <div className="top-right">
        <span role="status" aria-atomic="true" className={warning ? 'link-status is-warning' : 'link-status'}>
          {status}
        </span>
        <button type="button" className="desk-entry" title={hint} onClick={onOffline}
          aria-label={`打开离线工作台，${hint}`} data-ready={offlineReady}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3.5 14v3a2.5 2.5 0 0 0 2.5 2.5h12a2.5 2.5 0 0 0 2.5-2.5v-3" />
            <path d={offlineReady ? 'm6.5 9.5 3.7 3.7L18 5.4' : 'M12 3.5v10m-4-4 4 4 4-4'} />
          </svg>
          离线工作台
        </button>
        <span className="user">{user.name} · {user.unit}</span>
      </div>
    </header>
  </>;
}
