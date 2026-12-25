"""独立环境安装和运行。安装不拉取任何模型或接受协议。"""
import argparse
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['install', 'start', 'test', 'check'])
    parser.add_argument('--lab', type=Path, default=HERE.parents[2] / 'voice-lab')
    parser.add_argument('--ffmpeg', default=os.getenv('ASR_FFMPEG', 'ffmpeg'))
    parser.add_argument('--wheels', type=Path, help='只使用此目录中的离线 wheel')
    parser.add_argument('--whisper', action='store_true', help='额外安装 Whisper，或允许启动时回退')
    args = parser.parse_args()
    lab = args.lab.resolve()
    venv = lab / 'venv'
    python = venv / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if args.action == 'install':
        lab.mkdir(exist_ok=True, parents=True)
        if not python.is_file():
            subprocess.run([sys.executable, '-IB', '-m', 'venv', str(venv)], check=True)
        if not (venv / 'pyvenv.cfg').is_file():
            raise SystemExit('缺少独立虚拟环境，停止安装')
        source = (['--no-index', '--find-links', str(args.wheels.resolve())] if args.wheels
                  else ['--index-url', 'https://pypi.org/simple'])
        packages = ['numpy==2.3.5', 'sherpa-onnx==1.13.8']
        if args.whisper:
            packages.append('faster-whisper==1.2.1')
        cmd = [str(python), '-IB', '-m', 'pip', '--isolated', '--require-virtualenv',
               '--disable-pip-version-check', 'install', '--no-cache-dir', '--only-binary=:all:',
               '--retries', '1', '--timeout', '20', *source, *packages]
        return subprocess.call(cmd)
    if not python.is_file():
        raise SystemExit('请先执行 install')
    env = dict(os.environ, ASR_FFMPEG=args.ffmpeg, HF_HUB_OFFLINE='1',
               ASR_REQUIRE_SENSEVOICE='0' if args.whisper else '1', PYTHONUTF8='1')
    env.setdefault('ASR_MODEL_DIR', str(lab / 'models'))
    if args.action == 'test':
        cmd = ['test_asr.py']
    elif args.action == 'check':
        cmd = ['../asr_server.py', '--check']
    else:
        cmd = ['../asr_server.py']
    return subprocess.call([str(python), '-B', *cmd], env=env, cwd=HERE)


if __name__ == '__main__':
    sys.exit(main())
