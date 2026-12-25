import { useEffect, useRef, useState } from 'react';
import { canSpeak, speak, stopSpeaking } from '../lib/speech';

/** 原生模态框隔离工作台。只传入要给对方看的单句，不传整份研判。 */
export function ShowPhrase({source, text, lang, offline=false}: {source: string; text: string; lang: string; offline?: boolean}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const node = dialog.current;
    return () => { if (node?.open) { stopSpeaking(); node.close(); } };
  }, [text, lang, source]);
  if (!text) return null;
  return <>
    <button type="button" className="show-phrase" onClick={() => {
      performance.mark?.('tongshi:display-click');
      stopSpeaking(); setError(false); dialog.current?.showModal();
      if(dialog.current?.open) {
        performance.mark?.('tongshi:display-open');
        requestAnimationFrame(()=>{if(dialog.current?.open)performance.mark?.('tongshi:display-frame')});
      }
    }}>给对方看 <span aria-hidden="true">↗</span></button>
    <dialog className="phrase-screen" ref={dialog} aria-label="双语展示" onClose={stopSpeaking}>
      <div className="phrase-inner">
        <div className="phrase-content">
        <strong>通事　TONGSHI</strong>
        <div lang={lang} dir="auto" className="phrase-big">{text}</div>
        <p dir="auto">{source}</p>
        {error && <p role="status">此设备暂时无法播报，请阅读屏幕文字。</p>}
        <div className="phrase-actions">
          {!offline && canSpeak() && <button type="button" onClick={() => {stopSpeaking(); setError(!speak(text,lang));}}>▶ 播报译文</button>}
          <button type="button" onClick={() => dialog.current?.close()}>返回工作台</button>
        </div>
        </div>
        <footer className="phrase-school">中国人民警察大学</footer>
      </div>
    </dialog>
  </>;
}
