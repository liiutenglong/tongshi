import {lazy, Suspense, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {loadCompanion, onCompanionChange, type CompanionSettings} from '../lib/companion';

// 装饰拆分下载。隐身、窄屏、后台和开场时不取动画代码，失败也不打断现场工作。
const CompanionBody = lazy(() => import('./CompanionBody').catch(() => ({ default: () => <></> })));

/**
 * 玻璃小精灵。
 *
 * 用轻量物理：重力、地面/边界碰撞、拖拽抛掷、落地回弹。
 * 默认在左下角 Dock 附近；可拖动、点击有轻响和弹跳，滚动会受惊。
 */
export function GlassCompanion() {
  const [settings, setSettings] = useState<CompanionSettings>(loadCompanion);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);
  const lastHome = useRef<number | null>(null);

  useEffect(() => onCompanionChange(() => setSettings(loadCompanion())), []);
  useLayoutEffect(() => {
    // 与 field.css 中的隐藏条件一致。隐藏时卸载物理层，同时清理手势、定时器和传感器。
    const narrow = window.matchMedia('(max-width: 999px)');
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const shell = document.querySelector('.app-shell');
    const sync = () => {
      setVisible(!document.hidden && !narrow.matches && !shell?.hasAttribute('inert'));
      setReduced(motion.matches);
    };
    const observer = new MutationObserver(sync);
    if (shell) observer.observe(shell, { attributes: true, attributeFilter: ['inert'] });
    document.addEventListener('visibilitychange', sync);
    narrow.addEventListener('change', sync);
    motion.addEventListener('change', sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      narrow.removeEventListener('change', sync);
      motion.removeEventListener('change', sync);
    };
  }, []);

  if (!visible || !settings.enabled) return null;
  return <Suspense fallback={null}><CompanionBody settings={settings} reduced={reduced} lastHome={lastHome} /></Suspense>;
}

