import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeAudio } from './agent';

const MAX_MS = 60_000;

/** 所有输入框统一使用同一套追加规则：有内容就补分隔符，不覆盖用户已写内容 */
export function appendVoiceText(current: string, text: string): string {
  const next = String(text || '').trim();
  if (!next) return current;
  if (!current) return next;
  const sep = /[\s，。！？,.!?]$/.test(current) ? '' : '，';
  return current + sep + next;
}

export function languageLabel(code: string): string {
  const key = String(code || '').slice(0, 2).toLowerCase();
  const names: Record<string, string> = {
    zh: '中文',
    yu: '粤语',
    en: '英语',
    ja: '日语',
    ko: '韩语',
    ru: '俄语',
    ar: '阿拉伯语',
    th: '泰语',
    vi: '越南语',
    fr: '法语',
    de: '德语',
    es: '西班牙语',
    pt: '葡萄牙语',
  };
  return names[key] || (code ? code.toUpperCase() : '');
}

/** 只提示易错信息，保留原始转写，避免把同音词改成未经确认的事实。 */
export function voiceReviewHint(input: string, language: string): string {
  const focus: string[] = [];
  if (/没有|没|不[是曾]|未|更正|说错|\b(?:no|not|never|instead|correction|\w+n['’]t)\b/iu.test(input)) {
    focus.push('否定和更正后的说法');
  }
  if (/(?:译名|域名|匿名|[一二两三四五六七八九十\d]+名)翻译|\d+人|[一二两三四五六七八九十]+个人?|\b(?:people|persons?|interpreters?|guests?)\b/iu.test(input)) {
    focus.push('实际人数');
  }
  if (/各月|个月|[\d一二三四五六七八九十]+(?:月|日|号)|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|month)\b/iu.test(input)) {
    focus.push('具体月份和日期');
  }
  return `已识别为${languageLabel(language)}，请核对${focus.length ? focus.join('、') : '否定词、日期和数字'}。`;
}

function preferredMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const options = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return options.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

function speechFailure(err: unknown): string {
  const name = (err as { name?: string })?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '麦克风权限被拒绝，请在浏览器或系统设置里允许麦克风后重试';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '没有检测到麦克风，请检查设备';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风被其他程序占用，请关闭录音/会议软件后重试';
  }
  return '麦克风启动失败，请检查权限后重试';
}

/**
 * 浏览器只负责录音，识别交给服务端 SenseVoice（模型缺失时回退 Whisper）。
 * 这样不依赖 Google / Edge 的在线语音服务，桌面和手机走同一条链路，也能自动识别语言。
 */
export function useVoiceInput({
  token,
  onText,
  engine = 'sensevoice',
}: {
  token: string;
  onText: (text: string, language: string) => void;
  /** sensevoice 对中英日韩更准；whisper 用于翻译器的多语种 */
  engine?: 'sensevoice' | 'whisper';
}) {
  const [supported, setSupported] = useState(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.isSecureContext &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined'
    );
  });
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [language, setLanguage] = useState('');
  const [levels, setLevels] = useState<number[]>(() => [0.12, 0.22, 0.16, 0.26, 0.12]);
  const generation = useRef(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const starting = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const audioCtx = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const meterRaf = useRef<number | undefined>(undefined);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const stopMeter = useCallback(() => {
    if (meterRaf.current !== undefined) {
      window.cancelAnimationFrame(meterRaf.current);
      meterRaf.current = undefined;
    }
    try {
      analyser.current?.disconnect();
    } catch {
      /* ignore */
    }
    analyser.current = null;
    if (audioCtx.current) {
      audioCtx.current.close().catch(() => {});
      audioCtx.current = null;
    }
    setLevels([0.12, 0.22, 0.16, 0.26, 0.12]);
  }, []);

  useEffect(() => {
    setSupported(
      typeof window !== 'undefined' &&
        window.isSecureContext &&
        !!navigator.mediaDevices?.getUserMedia &&
        typeof MediaRecorder !== 'undefined',
    );
    function discard() {
      generation.current++;
      starting.current = false;
      setError(''); setLanguage('');
      window.clearTimeout(timer.current);
      const rec = recorder.current;
      if (rec) {
        rec.onstop = null; rec.ondataavailable = null; rec.onerror = null;
        if (rec.state !== 'inactive') rec.stop();
      }
      stream.current?.getTracks().forEach(t=>t.stop());
      recorder.current = null; stream.current = null;
      setRecording(false); setBusy(false); stopMeter();
    }
    window.addEventListener('tongshi:cancel-recording',discard);
    return () => { window.removeEventListener('tongshi:cancel-recording',discard); discard(); };
  }, [stopMeter]);

  const stop = useCallback(() => {
    window.clearTimeout(timer.current);
    const rec = recorder.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        setRecording(false);
      }
    }
  }, []);

  const start = useCallback(async () => {
    if (recording) {
      stop();
      return;
    }
    if (busy || starting.current || recorder.current) return;
    if (!supported) {
      setError('当前浏览器不支持录音，请用文字输入');
      return;
    }

    setError('');
    setLanguage('');
    starting.current = true;
    const chunks: Blob[] = [];
    const current = ++generation.current;
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (generation.current !== current) { media.getTracks().forEach(t=>t.stop()); return; }
      stream.current = media;
      const mimeType = preferredMime();
      const rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
      recorder.current = rec;

      rec.ondataavailable = (e) => {
        if (current === generation.current && e.data.size) chunks.push(e.data);
      };
      rec.onerror = () => {
        if (current !== generation.current) return;
        generation.current++;
        starting.current = false;
        window.clearTimeout(timer.current);
        rec.onstop = null;
        media.getTracks().forEach(t => t.stop());
        recorder.current = null;
        stream.current = null;
        setError('录音失败，请检查麦克风');
        setRecording(false);
        stopMeter();
      };
      rec.onstop = async () => {
        if (generation.current !== current) return;
        recorder.current = null;
        window.clearTimeout(timer.current);
        setRecording(false);
        stopMeter();
        media.getTracks().forEach((t) => t.stop());
        stream.current = null;

        const blob = new Blob(chunks, {
          type: rec.mimeType || mimeType || 'audio/webm',
        });
        if (blob.size < 800) {
          setError('录音太短了，请说完一句再停止');
          return;
        }

        setBusy(true);
        try {
          const result = await transcribeAudio(blob, token, engine);
          if (generation.current !== current) return;
          if (!result.text) {
            setError('没有听清，请靠近麦克风再说一次');
            return;
          }
          setLanguage(result.language);
          onTextRef.current(result.text, result.language);
        } catch (err) {
          if (generation.current !== current) return;
          const message = err instanceof Error && err.name==='TimeoutError' ? '识别超时，可直接打字或重新录音。' : err instanceof Error ? err.message : '';
          setError(!message || /fetch|network|load failed|语音识别服务暂不可用/i.test(message)
            ? '语音服务未连接，请先手动输入，或检查本地识别服务'
            : message);
        } finally {
          if (generation.current === current) setBusy(false);
        }
      };

      // 实时声纹：直接分析 MediaStream，不额外录一份音频。
      try {
        const Ctx = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          await ctx.resume().catch(() => {});
          if (generation.current !== current) { void ctx.close(); return; }
          const source = ctx.createMediaStreamSource(media);
          const node = ctx.createAnalyser();
          node.fftSize = 64;
          node.smoothingTimeConstant = 0.72;
          source.connect(node);
          audioCtx.current = ctx;
          analyser.current = node;
          const data = new Uint8Array(node.frequencyBinCount);
          let lastPaint = 0;
          const paint = (now: number) => {
            if (now - lastPaint > 55) {
              lastPaint = now;
              node.getByteFrequencyData(data);
              const bands: number[] = [];
              for (let b = 0; b < 5; b++) {
                const from = Math.floor((b * data.length) / 5);
                const to = Math.max(from + 1, Math.floor(((b + 1) * data.length) / 5));
                let sum = 0;
                for (let i = from; i < to; i++) sum += data[i];
                bands.push(Math.min(1, sum / (to - from) / 135));
              }
              setLevels(bands);
            }
            meterRaf.current = window.requestAnimationFrame(paint);
          };
          meterRaf.current = window.requestAnimationFrame(paint);
        }
      } catch {
        // 声纹只是反馈，音频分析失败不能阻断录音。
      }

      if (generation.current !== current) return;
      rec.start();
      starting.current = false;
      setRecording(true);
      timer.current = window.setTimeout(stop, MAX_MS);
    } catch (err) {
      if (generation.current !== current) return;
      starting.current = false;
      recorder.current = null;
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = null;
      setRecording(false);
      stopMeter();
      setError(speechFailure(err));
    }
  }, [busy, engine, recording, stop, stopMeter, supported, token]);

  return { supported, recording, busy, error, language, levels, start, stop };
}
