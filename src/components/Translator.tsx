import { useEffect, useRef, useState } from 'react';
import { ShowPhrase } from './ShowPhrase';
import { translateText } from '../lib/agent';
import { LANGUAGES } from '../lib/languages';
import { canSpeak, isSpeaking, speak, stopSpeaking } from '../lib/speech';
import { appendVoiceText, voiceReviewHint, useVoiceInput } from '../lib/voiceInput';
import { VoiceWave } from './VoiceWave';

/** 包含中文，供源语言和目标语言共用 */
const ALL_LANGS = [{ label: '中文', name: '中文', code: 'zh-CN' }, ...LANGUAGES];

const AUTO = 'auto';

/**
 * 现场翻译器。
 *
 * 对方说什么语言不确定时选「自动识别」，模型先认语言再翻；
 * 认得准的可以自己指定，识别用本地服务，翻译和播报复用话术那套。
 */
export function Translator({ token }: { token: string }) {
  const [from, setFrom] = useState<string>(AUTO);
  const [to, setTo] = useState('en-US');
  const [input, setInput] = useState('');
  const [out, setOut] = useState('');
  const [detected, setDetected] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const engine = from === AUTO
    ? 'sensevoice'
    : ['zh-CN', 'en-US', 'ja-JP', 'ko-KR'].includes(from)
      ? 'sensevoice'
      : 'whisper';
  const voice = useVoiceInput({
    token,
    engine,
    onText: (text, language) => {
      const raw = String(language || '').slice(0, 2).toLowerCase();
      const detected = ALL_LANGS.find((l) => l.code.slice(0, 2).toLowerCase() === raw)?.code || '';
      const currentTarget = ALL_LANGS.find((l) => l.code === to) ?? ALL_LANGS[1];
      let sourceCode = from;
      let targetCode = to;

      // 识别到语言后，翻译器自动把源语言和目标语言摆到正确方向。
      if (detected && from === AUTO) sourceCode = detected;
      const sourceForCompare = sourceCode === AUTO ? detected : sourceCode;
      if (detected && sourceForCompare && currentTarget.code.slice(0, 2).toLowerCase() === raw) {
        targetCode = raw === 'zh' ? 'en-US' : 'zh-CN';
      }
      if (sourceCode !== from) setFrom(sourceCode);
      if (targetCode !== to) setTo(targetCode);

      setInput((v) => appendVoiceText(v, text));
      // 识别后保留可编辑原文，核对否定、人数和时间后手动点翻译。
      setOut(''); setDetected(''); setErr('');
    },
  });

  const target = ALL_LANGS.find((l) => l.code === to) ?? ALL_LANGS[1];

  const playback = useRef<number | undefined>(undefined);
  const translating = useRef<AbortController | null>(null);
  const locked = busy || voice.recording || voice.busy;
  function stopPlayback() {
    window.clearInterval(playback.current);
    stopSpeaking(); setSpeaking(false);
  }
  function invalidate() {
    stopPlayback(); setOut(''); setDetected(''); setErr('');
  }
  useEffect(() => () => {
    translating.current?.abort();
    window.clearInterval(playback.current); stopSpeaking();
  }, []);

  async function run(
    text = input,
    options?: { sourceCode?: string; targetCode?: string; detect?: boolean },
  ) {
    const t = text.trim();
    if (!t || locked || translating.current) return;

    const sourceCode = options?.sourceCode ?? from;
    const targetCode = options?.targetCode ?? to;
    const targetLang = ALL_LANGS.find((l) => l.code === targetCode) ?? target;
    const detect = options?.detect ?? sourceCode === AUTO;

    const request = new AbortController();
    translating.current = request;
    setBusy(true); invalidate();

    try {
      const r = await translateText(t, targetLang.name, token, request.signal, targetLang.code, detect);
      if (request.signal.aborted) return;
      setOut(r.text);
      if (r.from) setDetected(r.from);
    } catch (err) {
      if (request.signal.aborted) return;
      setErr(err instanceof Error && err.name==='TimeoutError'?'翻译等待超时，原文已保留。可重试或使用本地问句。':'翻译没成功，稍后再试一次');
    } finally {
      translating.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function swap() {
    if (from === AUTO || locked) return;
    invalidate();
    setFrom(to);
    setTo(from);
    if (out) {
      setInput(out);
      setOut('');
    }
  }

  function play() {
    if (!out) return;
    if (speaking) {
      stopPlayback();
      return;
    }
    if (!speak(out, target.code)) {
      setErr('当前浏览器不支持语音播报');
      return;
    }
    setSpeaking(true);
    playback.current = window.setInterval(() => {
      if (!isSpeaking()) {
        setSpeaking(false);
        window.clearInterval(playback.current);
      }
    }, 400);
  }

  return (
    <section className="translator">
      <div className="tr-head">
        <h3>翻译器</h3>
        <span className="tr-hint">先核对录音文字，再点翻译</span>
      </div>

      <div className="tr-langs">
        <select disabled={locked} value={from} onChange={(e) => { invalidate(); setFrom(e.target.value); }} aria-label="源语言">
          <option value={AUTO}>自动识别 · 中英日韩粤</option>
          {ALL_LANGS.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>

        <button className="tr-swap" onClick={swap} disabled={locked || from === AUTO} aria-label="对调语言">
          ⇄
        </button>

        <select disabled={locked} value={to} onChange={(e) => { invalidate(); setTo(e.target.value); }} aria-label="目标语言">
          {ALL_LANGS.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </div>

      <div className="tr-input">
        <textarea
          rows={2}
          value={input}
          readOnly={locked}
          onChange={(e) => { invalidate(); setInput(e.target.value); }}
          placeholder={voice.recording ? '正在听…' : '说一句，或把对方的话打进来'}
        />
        <button
          type="button"
          className={`tr-mic${voice.recording ? ' is-on' : ''}`}
          onClick={()=>{ if(!voice.recording) invalidate(); void voice.start() }}
          disabled={busy || voice.busy || (!voice.supported && !voice.recording)}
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
      </div>
      {(voice.error || !voice.supported || voice.language) && (
        <p className="mic-hint" role="status">
          {voice.error ||
            (voice.language
              ? voiceReviewHint(input, voice.language)
              : '当前浏览器不支持录音，请用文字输入')}
        </p>
      )}

      <div className="tr-actions">
        <button className="tr-go" onClick={() => run()} disabled={busy || voice.busy || voice.recording || !input.trim()}>
          {busy ? '翻译中…' : '翻译'}
        </button>
        {input && (
          <button disabled={locked} className="tr-clear" onClick={() => { invalidate(); setInput(''); }}>
            清空
          </button>
        )}
      </div>

      {err && <p className="tr-err">{err}</p>}

      {out && (
        <div className="tr-out">
          <div className="tr-out-head">
            <span>
              {detected ? `识别为${detected} → ` : ''}
              {target.label}
            </span>
            {canSpeak() && <button onClick={play}>{speaking ? '停止' : '播报'}</button>}
          </div>
          <p dir="auto">{out}</p>
          <ShowPhrase source={input} text={out} lang={target.code} />
        </div>
      )}
    </section>
  );
}
