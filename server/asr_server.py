"""通事离线 ASR。只从本地装载模型，默认优先 SenseVoice。"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    import numpy as np
except ImportError as exc:
    raise SystemExit('当前 Python 无法导入 NumPy，请在 ASR 独立环境完成 install') from exc

try:
    from zhconv import convert as to_simplified
except ImportError:
    def to_simplified(text, target="zh-cn"):
        return text

HOST = '127.0.0.1'
PORT = int(os.getenv('ASR_PORT', '8790'))
ROOT = Path(os.getenv('ASR_MODEL_DIR', '/opt/tongshi/models'))
SENSE = Path(os.getenv('ASR_SENSEVOICE_DIR', ROOT / 'sensevoice'))
WHISPER = Path(os.getenv('ASR_WHISPER_DIR', ROOT / 'whisper-tiny'))
FFMPEG = os.getenv('ASR_FFMPEG', 'ffmpeg')
MAX_BYTES = 24 * 1024 * 1024
# 浏览器 60 秒自动停录，允许少量编码及计时偏差，超长输入明确拒绝。
MAX_SECONDS = 65
RATE = 16000
engine = ''
recognizer = whisper = None
lock = threading.Lock()
load_lock = threading.Lock()
slots = threading.BoundedSemaphore(2)


class Unavailable(RuntimeError):
    pass


def ensure_whisper():
    global whisper
    with load_lock:
        if whisper is None:
            if not (WHISPER / 'model.bin').is_file() or not (WHISPER / 'tokenizer.json').is_file():
                raise Unavailable('多语种识别未安装，请配置本地 Whisper 模型和词表')
            try:
                from faster_whisper import WhisperModel
                whisper = WhisperModel(str(WHISPER.resolve()), device='cpu', compute_type='int8',
                                       local_files_only=True)
            except Exception as exc:
                raise Unavailable('本地 Whisper 加载失败，请检查 faster-whisper 及模型') from exc
    return whisper


def load_engine():
    global engine, recognizer
    if not shutil.which(FFMPEG):
        raise Unavailable('未找到 ffmpeg，请设置 ASR_FFMPEG')
    model, tokens = SENSE / 'model.int8.onnx', SENSE / 'tokens.txt'
    try:
        if not all(p.is_file() and p.stat().st_size for p in (model, tokens)):
            raise Unavailable('缺少 SenseVoice model.int8.onnx 或 tokens.txt')
        expected = os.getenv('ASR_MODEL_SHA256')
        if expected:
            with model.open('rb') as f:
                if hashlib.file_digest(f, 'sha256').hexdigest() != expected.lower():
                    raise Unavailable('SenseVoice 模型 SHA-256 不一致，停止加载')
        import sherpa_onnx
        candidate = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model), tokens=str(tokens), num_threads=2,
            use_itn=True, language='auto', debug=False, provider='cpu')
        # 真实执行一次推理后才声明模型就绪。
        decode_sense(candidate, np.zeros(RATE, dtype=np.float32))
        recognizer, engine = candidate, 'sensevoice'
    except Exception as exc:
        print('SenseVoice:', exc, file=sys.stderr, flush=True)
        if os.getenv('ASR_REQUIRE_SENSEVOICE') == '1':
            raise Unavailable('已要求 SenseVoice，启动中止') from exc
        ensure_whisper()
        engine = 'whisper'
    if engine == 'sensevoice' and os.getenv('ASR_PRELOAD_MULTILINGUAL', '1') == '1':
        if WHISPER.is_dir():
            try:
                ensure_whisper()
            except Unavailable as exc:
                print(exc, file=sys.stderr, flush=True)


def normalize_lang(raw):
    lang = (raw or '').strip().lower()
    for token in lang.replace('|', ' ').replace('<', ' ').replace('>', ' ').split():
        if token in {'zh', 'en', 'yue', 'ja', 'ko'}:
            return token
    return 'zh' if lang in {'zh-cn', 'zh-tw'} else ''


def decode_audio(path):
    # 使用可寻址的临时文件以兼容尾部 moov 的 MP4。禁用网络输入。
    try:
        audio = subprocess.run([
            FFMPEG, '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
            '-format_whitelist', 'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,wav',
            '-i', str(path), '-map', '0:a:0', '-t', str(MAX_SECONDS + 1),
            '-f', 'f32le', '-ac', '1', '-ar', str(RATE), 'pipe:1'],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20, check=True)
    except subprocess.CalledProcessError as exc:
        raise ValueError('音频格式错误或录音损坏，请重新录音') from exc
    samples = np.frombuffer(audio.stdout, dtype='<f4')
    if not samples.size or not np.isfinite(samples).all():
        raise ValueError('未能解码音频')
    if samples.size > RATE * MAX_SECONDS:
        raise ValueError('录音过长，请分段录音')
    return samples


def decode_sense(model, samples):
    stream = model.create_stream()
    stream.accept_waveform(RATE, samples)
    model.decode_stream(stream)
    return stream.result


def transcribe(path, requested_engine=''):
    selected = requested_engine or engine
    if selected == 'sensevoice' and recognizer is None:
        raise Unavailable('SenseVoice 未就绪')
    if selected == 'whisper':
        ensure_whisper()
    elif selected != 'sensevoice':
        raise ValueError('不支持该识别引擎')
    samples = decode_audio(path)
    # 数字静音不送模型。不设高音量门限，避免误删轻声的否定词。
    if not np.any(samples):
        return dict(text='', language='', probability=None, engine=selected)
    with lock:
        if selected == 'sensevoice':
            # 直接在内存补首尾上下文，不让使用者等静音计时，也不重写识别结果。
            padded = np.pad(samples, (RATE * 160 // 1000, RATE * 100 // 1000))
            result = decode_sense(recognizer, padded)
            text = result.text.strip()
            lang = normalize_lang(getattr(result, 'lang', ''))
            probability = None  # 此分支未提供可信概率，不能固定填 0.99。
        else:
            segments, info = whisper.transcribe(samples, beam_size=1, vad_filter=True,
                                                condition_on_previous_text=False)
            text = ''.join(segment.text for segment in segments).strip()
            lang = info.language or ''
            probability = round(float(info.language_probability or 0), 3)
    # 不进行易改变事实的同音替换，也不对日语文本做简繁转换。
    if lang in {'zh', 'yue'}:
        text = to_simplified(text, 'zh-cn')
    return dict(text=text, language=lang, probability=probability, engine=selected)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # 不记录请求内容或 URL。

    def reply(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != '/health':
            return self.reply(404, {'message': '未知路径'})
        self.reply(200 if engine else 503, dict(ready=bool(engine), engine=engine,
                   sensevoice=recognizer is not None, whisper_loaded=whisper is not None))

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path != '/asr':
            return self.reply(404, {'message': '未知路径'})
        selected = parse_qs(parsed.query).get('engine', [''])[0]
        if selected not in {'', 'sensevoice', 'whisper'}:
            return self.reply(400, {'message': '不支持该识别引擎'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            size = 0
        if not 0 < size <= MAX_BYTES:
            return self.reply(413 if size > MAX_BYTES else 400, {'message': '音频为空或过大'})
        if not slots.acquire(blocking=False):
            return self.reply(503, {'message': '本机语音服务繁忙，请稍后重试'})
        try:
            self.connection.settimeout(10)
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError('录音传输不完整')
            with tempfile.TemporaryDirectory(prefix='tongshi-asr-') as tmp:
                path = Path(tmp) / 'input.audio'
                path.write_bytes(data)
                payload = transcribe(path, selected)
        except Unavailable as exc:
            return self.reply(503, {'message': str(exc)})
        except ValueError:
            return self.reply(422, {'message': '录音损坏、格式不支持或时长超过 65 秒'})
        except (TimeoutError, subprocess.TimeoutExpired):
            return self.reply(504, {'message': '录音读取或解码超时'})
        except Exception as exc:
            print('ASR failed:', type(exc).__name__, file=sys.stderr)
            return self.reply(500, {'message': '本地识别失败，请核对模型和依赖'})
        finally:
            slots.release()
        self.reply(200, payload)


if __name__ == '__main__':
    try:
        load_engine()
    except Unavailable as exc:
        raise SystemExit(str(exc))
    if '--check' in sys.argv:
        print(f'ASR checked: {engine}, whisper_loaded={whisper is not None}')
        sys.exit(0)
    with ThreadingHTTPServer((HOST, PORT), Handler) as server:
        print(f'ASR ready: {engine} at {HOST}:{server.server_port}', flush=True)
        server.serve_forever()
