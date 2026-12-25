"""用固定合成短句跑真实 Node、Python 与本地模型。隔离临时网站，不读取个人配置。"""
import argparse
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from benchmark import SAMPLES, normalize, negative

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]


@contextmanager
def launch(argv, folder, env, pattern):
    child = subprocess.Popen(argv, cwd=folder, stdout=subprocess.PIPE, stderr=None,
                             env=env, text=True, encoding='utf-8', errors='replace')
    lines = queue.Queue()
    def listen():
        for line in child.stdout:
            match = re.search(pattern, line)
            if match:
                lines.put(int(match.group(1)))
                return
        lines.put(None)
    threading.Thread(target=listen, daemon=True).start()
    try:
        try:
            port = lines.get(timeout=70)
        except queue.Empty:
            raise SystemExit('服务启动超时')
        if not port:
            raise SystemExit('服务未正常启动')
        yield port
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        child.stdout.close()


def request(port, route, data=None, token=None, mime='application/json'):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=48)
    headers = {'Content-Type': mime}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    try:
        conn.request('GET' if data is None else 'POST', route, body=data, headers=headers)
        resp = conn.getresponse()
        if resp.status != 200:
            raise SystemExit(f'{route} HTTP {resp.status}')
        return json.loads(resp.read())
    finally:
        conn.close()


def main(lab):
    env = dict(os.environ, AGENT_PORT='0', ASR_PORT='0', AGENT_HOST='127.0.0.1',
               ASR_REQUIRE_SENSEVOICE='1', ASR_PRELOAD_MULTILINGUAL='0', HF_HUB_OFFLINE='1',
               LLM_API_KEY='', VITE_LLM_KEY='', LAW_API_KEY='', VITE_LAW_API_KEY='',
               SESSION_SECRET='', NODE_ENV='test', DEMO_ACCOUNT_BADGE='001984', PYTHONUTF8='1')
    env.setdefault('ASR_MODEL_DIR', str(lab/'models'))
    with tempfile.TemporaryDirectory(prefix='tongshi-loopback-') as tmp:
        folder = Path(tmp)
        (folder/'src/data').mkdir(parents=True)
        (folder/'server').mkdir()
        for src in [*list((APP/'server').glob('*.mjs')), APP/'src/data/statutes.json']:
            shutil.copyfile(src, folder / src.relative_to(APP))
        with launch([sys.executable, '-B', str(APP/'server/asr_server.py')], folder, env,
                    r'ASR ready: sensevoice at 127\.0\.0\.1:(\d+)') as worker:
            health = request(worker, '/health')
            if not health.get('ready') or not health.get('sensevoice'):
                raise SystemExit('模型未准备好')
            env['ASR_PORT'] = str(worker)
            with launch(['node', 'server/agent.mjs'], folder, env, r'http://127\.0\.0\.1:(\d+)') as web:
                token = request(web, '/api/login', b'{"badge":"001984","password":"tongshi"}')['token']
                # 音频转封装在计时开始前完成。每种格式 2 条中文、2 条英文。
                for ext in ['webm', 'mp4', 'ogg', 'wav']:
                    for i in (0, 1, 4, 5):
                        lang, sentence, neg = SAMPLES[i]
                        source = lab/'synthetic'/f'{i}-{lang}.wav'
                        audio = folder/f'{i}.{ext}'
                        if ext == 'wav':
                            shutil.copyfile(source, audio)
                        else:
                            subprocess.run([env.get('ASR_FFMPEG', 'ffmpeg'), '-nostdin', '-v', 'error',
                                            '-i', str(source), '-c:a', 'aac' if ext == 'mp4' else 'libopus',
                                            str(audio)], check=True, timeout=20)
                        payload = audio.read_bytes()
                        started = time.perf_counter()
                        reply = request(web, '/api/asr', payload, token, 'audio/'+ext)
                        ms = round(1000*(time.perf_counter()-started), 1)
                        if reply.get('engine') != 'sensevoice':
                            raise SystemExit('未连接指定的本地引擎')
                        text = reply['text']
                        print(json.dumps(dict(sample=i, format=ext, expected=sentence, actual=text,
                                              language=reply['language'], ms=ms, exact=normalize(sentence)==normalize(text),
                                              polarity=bool(text) and negative(text)==neg), ensure_ascii=False), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lab', type=Path, default=APP.parent / 'voice-lab')
    main(parser.parse_args().lab.resolve())
