"""仅使用 Windows 离线 SAPI 合成固定样本。识别直接调用本机 SenseVoice，不访问 HTTP。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import statistics
import subprocess
import sys
import time
import wave

SAMPLES = [
    ('zh', '我已经办理了住宿登记。', False),
    ('zh', '我没有办理住宿登记。', True),
    ('zh', '我需要帮助。', False),
    ('zh', '我不需要帮助。', True),
    ('en', 'I have registered.', False),
    ('en', 'I have not registered.', True),
    ('en', 'I need help.', False),
    ('en', 'I do not need help.', True),
    ('zh', '我在十二月二十日到达。', False),
    ('zh', '我们一共住了三天。', False),
    ('zh', '我的护照不在身上。', True),
    ('zh', '我把护照放在酒店了。', False),
    ('zh', '我不会说中文。', True),
    ('zh', '我已经联系了朋友。', False),
    ('en', 'I arrived on December twentieth.', False),
    ('en', 'I stayed for three days.', False),
    ('en', 'I do not have my passport with me.', True),
    ('en', 'My passport is at the hotel.', False),
    ('en', 'I cannot speak Chinese.', True),
    ('en', 'I have called my friend.', False),
]
# 额外验证组在确定前后补静音参数后建立，和首批样本分开计分。
VALIDATION = [
    ('zh', '不是今天，是昨天晚上。', True),
    ('zh', '我们有两个人。', False),
    ('zh', '我没有受伤。', True),
    ('zh', '我不认识他。', True),
    ('zh', '我需要一名翻译。', False),
    ('zh', '朋友已经在网上登记了。', False),
    ('zh', '我没有带护照原件。', True),
    ('zh', '我上个月二十五号入境。', False),
    ('zh', '我不会写汉字。', True),
    ('zh', '我的酒店在车站附近。', False),
    ('en', 'I was not there last night.', True),
    ('en', 'There are two of us.', False),
    ('en', 'I am not injured.', True),
    ('en', 'I do not know him.', True),
    ('en', 'I need an interpreter.', False),
    ('en', 'My friend has already registered online.', False),
    ('en', 'I did not bring my original passport.', True),
    ('en', 'I entered the country on the fifth of May.', False),
    ('en', 'I cannot write in Chinese.', True),
    ('en', 'My hotel is near the station.', False),
]
SAPI = r'''
$ErrorActionPreference='Stop'
$s=New-Object -ComObject SAPI.SpVoice
$v=$s.GetVoices('Language='+$env:SAMPLE_LCID)
if (!$v.Count) {throw 'No matching local SAPI voice'}
$s.Voice=$v.Item(0)
$f=New-Object -ComObject SAPI.SpFileStream
$f.Open($env:SAMPLE_PATH,3,$false)
try {$s.AudioOutputStream=$f; $null=$s.Speak($env:SAMPLE_TEXT,16)} finally {$f.Close()}
'''


def synth(path, lang, text):
    env = dict(os.environ, SAMPLE_LCID='804' if lang == 'zh' else '409',
               SAMPLE_PATH=str(path), SAMPLE_TEXT=text)
    subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', SAPI],
                   check=True, env=env, timeout=15)
    with wave.open(str(path)) as stream:
        if stream.getnframes() < stream.getframerate() / 4:
            raise ValueError('无有效合成音频')


def normalize(text):
    return re.sub(r'[^a-z0-9\u4e00-\u9fff]', '', text.lower())


def negative(text):
    return bool(re.search(r'没|不|未|無|无|\b(?:not|never|no|cannot)\b|n[’\x27]t\b', text, re.I))


def with_noise(source, output, seed):
    # 固定种子，加入全片均方根信噪比约 12 dB 的白噪声，不代表现场环境。
    import numpy as np
    with wave.open(str(source), 'rb') as wav:
        if wav.getsampwidth() != 2:
            raise ValueError('需要 16 位 PCM 样本')
        params = wav.getparams()
        pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype(float)
    rms = np.sqrt(np.mean(pcm ** 2))
    noise = np.random.default_rng(seed).normal(0, rms / 10 ** (12 / 20), pcm.size)
    with wave.open(str(output), 'wb') as wav:
        wav.setparams(params)
        wav.writeframes(np.clip(np.rint(pcm + noise), -32768, 32767).astype('<i2').tobytes())


def benchmark(folder, noisy=False, samples=SAMPLES):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    os.environ.update(ASR_REQUIRE_SENSEVOICE='1', ASR_PRELOAD_MULTILINGUAL='0', HF_HUB_OFFLINE='1')
    import asr_server as a
    from importlib.metadata import version
    start = time.perf_counter()
    try:
        a.load_engine()
    except a.Unavailable as exc:
        raise SystemExit(str(exc))
    print(json.dumps(dict(engine=a.engine, load_warmup_ms=round((time.perf_counter()-start)*1000, 1),
                          sherpa=version('sherpa-onnx'))))
    for name in ('model.int8.onnx', 'tokens.txt'):
        with (a.SENSE / name).open('rb') as stream:
            print(json.dumps({name: hashlib.file_digest(stream, 'sha256').hexdigest()}))
    passed = True
    for i, (lang, expected, neg) in enumerate(samples):
        path = folder / f'{i}-{lang}.wav'
        if noisy:
            output = folder / f'{i}-{lang}-noise12.wav'
            with_noise(path, output, 1221+i)
            path = output
        with wave.open(str(path)) as stream:
            duration = stream.getnframes() / stream.getframerate()
        times = []
        for run in range(3):
            start = time.perf_counter()
            result = a.transcribe(path, 'sensevoice')
            elapsed = time.perf_counter() - start
            times.append(elapsed)
            text = result['text']
            exact = normalize(text) == normalize(expected)
            polarity = bool(text) and negative(text) == neg
            passed &= exact and polarity and result['language'] == lang
            print(json.dumps(dict(sample=i, run=run+1, condition='noise12' if noisy else 'clean', lang=lang, expected=expected, actual=text,
                                  language=result['language'], exact=exact, polarity=polarity,
                                  seconds=round(duration, 3), ms=round(elapsed*1000, 1),
                                  rtf=round(elapsed/duration, 3)), ensure_ascii=False))
        print(json.dumps(dict(sample=i, median_ms=round(statistics.median(times)*1000, 1))))
    return 0 if passed else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['synth', 'bench'])
    parser.add_argument('--lab', type=Path, default=Path(__file__).resolve().parents[3] / 'voice-lab')
    parser.add_argument('--noise', action='store_true', help='识别时加入约 12 dB 白噪声')
    parser.add_argument('--validation', action='store_true', help='使用独立的 20 句验证样本')
    args = parser.parse_args()
    samples = VALIDATION if args.validation else SAMPLES
    lab = args.lab.resolve()
    folder = lab / ('validation' if args.validation else 'synthetic')
    os.environ.setdefault('ASR_MODEL_DIR', str(lab / 'models'))
    if args.action == 'bench':
        sys.exit(benchmark(folder, args.noise, samples))
    folder.mkdir(exist_ok=True, parents=True)
    failed = set()
    for i, (lang, text, _) in enumerate(samples):
        if lang in failed:
            continue
        path = folder / f'{i}-{lang}.wav'
        if path.exists():
            raise SystemExit(f'已有样本，请使用新的 --lab 目录，避免覆盖 {path.name}')
        try:
            synth(path, lang, text)
        except (subprocess.SubprocessError, OSError, ValueError, wave.Error, EOFError) as exc:
            path.unlink(missing_ok=True)
            print(lang, type(exc).__name__, file=sys.stderr)
            failed.add(lang)
    sys.exit(1 if failed else 0)
