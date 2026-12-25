import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

type Phase = 'greetings' | 'logo' | 'charging' | 'zooming';

const GREETINGS = [
  { text: '你好', lang: 'zh-CN' },
  { text: 'Hello', lang: 'en-US' },
  { text: 'Hola', lang: 'es-ES' },
  { text: 'Bonjour', lang: 'fr-FR' },
  { text: 'Hallo', lang: 'de-DE' },
  { text: 'Привет', lang: 'ru-RU' },
  { text: 'مرحبا', lang: 'ar-SA' },
  { text: 'こんにちは', lang: 'ja-JP' },
  { text: '안녕하세요', lang: 'ko-KR' },
  { text: 'नमस्ते', lang: 'hi-IN' },
  { text: 'Merhaba', lang: 'tr-TR' },
  { text: 'Halo', lang: 'id-ID' },
  { text: 'Olá', lang: 'pt-BR' },
  { text: 'Ciao', lang: 'it-IT' },
];

const GREETING_MS = 1050;

function BrandMark() {
  return (
    <svg className="boot-brand-mark" viewBox="0 0 1024 1024" aria-hidden="true">
      <g fill="currentColor">
        <rect x="292" y="328" width="440" height="94" rx="47" />
        <rect x="318" y="328" width="94" height="354" rx="47" />
        <rect x="612" y="328" width="94" height="354" rx="47" />
        <circle cx="512" cy="535" r="64" />
      </g>
    </svg>
  );
}

/** 挂载后问候和加载并行。只在真实页面提交后才允许退出。 */
export function BootSplash({ready, onFinish}:{ready:boolean; onFinish:()=>void}) {
  const [phase,setPhase]=useState<Phase>('greetings');
  const [greetIndex,setGreetIndex]=useState(0);
  const [fast,setFast]=useState(false);
  const [isTouch]=useState(()=>matchMedia('(pointer: coarse)').matches);
  const [reduce]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [start]=useState(()=>performance.now());
  const rootRef=useRef<HTMLDivElement>(null);
  const wordRef=useRef<HTMLSpanElement>(null);
  const [wordBox,setWordBox]=useState({w:0,h:0});
  const moveRaf=useRef<number|null>(null);
  const pointerPos=useRef<{x:number;y:number}|null>(null);
  const finished=useRef(false);
  const readyAt=useRef<number|null>(null);
  function endBoot(){if(!finished.current && ready){finished.current=true;onFinish()}}
  useEffect(()=>{
    const root=document.documentElement,prev=root.style.overflow;
    root.style.overflow='hidden';
    function skip(e:KeyboardEvent){
      if(!e.isComposing && !e.altKey && !e.metaKey && !e.ctrlKey && ['Enter',' ','Escape'].includes(e.key)){
        e.preventDefault();setFast(true);
      }
    }
    window.addEventListener('keydown',skip);
    return ()=>{root.style.overflow=prev;window.removeEventListener('keydown',skip);if(moveRaf.current!==null)cancelAnimationFrame(moveRaf.current)};
  },[]);
  useEffect(()=>{
    if(phase!=='greetings' || reduce)return;
    const id=window.setInterval(()=>setGreetIndex(i=>(i+1)%GREETINGS.length),GREETING_MS);
    return ()=>clearInterval(id);
  },[phase,reduce]);
  useEffect(()=>{
    if(!ready)return;
    if(fast||reduce){endBoot();return}
    // 按已花时间抵扣等待，慢网络上不再额外强制播放整套动画。
    const elapsed=performance.now()-start;
    // 收尾总预算：就绪后最多再走约 0.62s（慢载入压到 0.13s），阶段仍逐个渲染，
    // 只是每段都压短；真正的硬上限由下面的独立计时器兜底（0.7s / 0.15s）。
    const slow=elapsed>1200;
    const [delay,next]:[number,Phase|null]=phase==='greetings' ? [slow?0:Math.min(300,Math.max(0,470-elapsed)),'logo']
      : phase==='logo' ? [slow?40:120,'charging']
      : phase==='charging' ? [slow?30:60,'zooming'] : [slow?60:140,null];
    const id=window.setTimeout(()=>{if(next)setPhase(next);else endBoot()},delay);
    return ()=>clearTimeout(id);
  },[ready,phase,fast,reduce,start]);
  // 收尾上限：页面一旦就绪，最多再等 CAP 毫秒就进入工作台，不等动画播完。
  // 慢载入（就绪时已花 >1.2s）只留 150ms 收尾，避免雪上加霜。
  // 只在 ready 之后启动，所以不会提前解锁未就绪页面；ready 前连挂载都不受影响。
  useEffect(()=>{
    if(!ready)return;
    if(readyAt.current===null)readyAt.current=performance.now();
    const cap=(readyAt.current-start)>1200?150:700;
    const left=Math.max(0,cap-(performance.now()-readyAt.current));
    const id=window.setTimeout(()=>endBoot(),left);
    return ()=>clearTimeout(id);
  },[ready,phase,start]);
  const hint=ready?'轻触跳过动画':fast?'就绪后立即进入':'正在准备页面 · 可轻触跳过动画';

  // 指针视差：pointermove 在桌面/触屏上可能每秒触发上百次，直接写 CSS 变量会让
  // 14 个依赖 --boot-mx/--boot-my 的元素反复重算 transform，其中 .boot-glass 还带
  // transition，会被不断打断重启，主线程一直忙。这里合并到每帧最多一次；
  // 触屏没有 hover 视差的意义，直接跳过，省掉整条重算链路。
  function move(e: ReactPointerEvent<HTMLDivElement>) {
    if (isTouch) return;
    pointerPos.current = { x: e.clientX, y: e.clientY };
    if (moveRaf.current !== null) return;
    moveRaf.current = window.requestAnimationFrame(() => {
      moveRaf.current = null;
      const el = rootRef.current;
      const pos = pointerPos.current;
      if (!el || !pos) return;
      const r = el.getBoundingClientRect();
      const mx = ((pos.x - r.left) / r.width - 0.5) * 2;
      const my = ((pos.y - r.top) / r.height - 0.5) * 2;
      el.style.setProperty('--boot-mx', mx.toFixed(3));
      el.style.setProperty('--boot-my', my.toFixed(3));
    });
  }

  // 用真实文字的排版尺寸驱动小玻璃，而不是按字符数猜大小。
  useLayoutEffect(() => {
    if (phase !== 'greetings') return;
    const el = wordRef.current;
    if (!el) return;
    const measure = () => {
      setWordBox({ w: el.offsetWidth, h: el.offsetHeight });
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [greetIndex, phase]);

  const greeting = GREETINGS[greetIndex];
  // 真实文字尺寸 + 内边距，换算成小玻璃的宽高比例。
  const measuredW = wordBox.w || Math.max(120, greeting.text.length * 38);
  const measuredH = wordBox.h || 82;
  const desiredW = Math.min(510, Math.max(248, measuredW + 150));
  const desiredH = Math.min(270, Math.max(206, measuredH + 108));
  const lensScaleX = phase === 'greetings'
    ? Math.max(0.72, Math.min(1.42, desiredW / 360))
    : 0.683;
  const lensScaleY = phase === 'greetings'
    ? Math.max(0.92, Math.min(1.10, desiredH / 222))
    : 1.018;

  return (
    <div
      ref={rootRef}
      className={`boot-splash is-${phase}`}
      role="button" tabIndex={0} aria-label={hint}
      onPointerMove={move} onClick={()=>setFast(true)}
      onAnimationEnd={(e)=>{if(phase==='zooming' && e.target===e.currentTarget)endBoot()}}
    >
      <span className="boot-sr" role="status" aria-live="polite">{hint}</span>
      <div className="boot-cosmos" aria-hidden="true">
        <span className="boot-nebula" />
        <span className="boot-stars s1" />
        <span className="boot-stars s2" />
        <span className="boot-shooting-star q1" />
        <span className="boot-shooting-star q2" />
      </div>

      <div className="boot-aurora" aria-hidden="true">
        <i className="boot-blob b1" />
        <i className="boot-blob b2" />
        <i className="boot-blob b3" />
      </div>

      <div className="boot-glass" aria-hidden="true">
        <span className="boot-glass-sheen" />
        <span className="boot-glass-caustic c1" />
        <span className="boot-glass-caustic c2" />
        <span className="boot-glass-edge" />
        <span className="boot-seam s1" />
        <span className="boot-seam s2" />
        <span className="boot-seam s3" />
        <span className="boot-dust d1" />
        <span className="boot-dust d2" />
        <span className="boot-dust d3" />
        <span className="boot-dust d4" />
        <span className="boot-dust d5" />
        <span className="boot-dust d6" />
      </div>

      <div className="boot-orbit-system" aria-hidden="true">
        <span className="boot-orbit-line o1" />
        <span className="boot-orbit-line o2" />
        <span className="boot-orbit-spinner sp1"><i className="boot-moon m1" /></span>
        <span className="boot-orbit-spinner sp2"><i className="boot-moon m2" /></span>
      </div>

      <div
        className={`boot-lens${phase === 'logo' ? ' is-logo' : ''}`}
        style={{
          ['--boot-lens-sx' as string]: lensScaleX.toFixed(3),
          ['--boot-lens-sy' as string]: lensScaleY.toFixed(3),
        }}
        aria-hidden="true"
      >
        <div className="boot-lens-inner">
          <span className="boot-lens-halo" />
          <span className="boot-lens-ring r1" />
        <span className="boot-lens-core" />
        <span className="boot-lens-ring r2" />
        <span className="boot-lens-ring r3" />
        <span className="boot-lens-rim" />
        <div className="boot-ripples" key={`${greetIndex}-${phase}`}>
          <span className="boot-ripple p1" />
          <span className="boot-ripple p2" />
          <span className="boot-ripple p3" />
        </div>
          <span className="boot-lens-spec" />
          <span className="boot-lens-glint" />
          <span className="boot-lens-water" />
          <span className="boot-lens-crescent" />
          <span key={`shimmer-${greetIndex}-${phase}`} className="boot-lens-shimmer" aria-hidden="true">
            <i />
          </span>
          <span className="boot-lens-orbit" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        </div>
      </div>

      <div className="boot-center">
        {phase === 'greetings' && (
          <span key={`aura-${greetIndex}`} className="boot-word-aura" aria-hidden="true" />
        )}
        {phase === 'greetings' && (
          <span
            key={greetIndex}
            ref={wordRef}
            className="boot-word"
            lang={greeting.lang}
          >
            {greeting.text}
          </span>
        )}

        {phase !== 'greetings' && (
          <div className={`boot-final${phase === 'logo' ? ' is-on' : ''}`}>
            <BrandMark />
            <span className="boot-final-name">通事</span>
            <span className="boot-final-en">TONGSHI</span>
          </div>
        )}
      </div>

      <div className="boot-footer">
        <span className={`boot-hint ${ready?'is-ready':'is-loading'}`}>{hint}</span>
        <span className="boot-status"><i aria-hidden="true" />{ready?'自动进入':'通事 TONGSHI'}</span>
      </div>
      <div className={`boot-progress${ready ? ' is-ready' : ''}`} aria-hidden="true"><i /></div>
      {phase === 'charging' && <span className="boot-charge" aria-hidden="true" />}
      {phase === 'zooming' && (
        <span className="boot-tap-ripple" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
    </div>
  );
}
