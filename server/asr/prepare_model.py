"""核对固定发布包，仅安装 SenseVoice 模型和词表。不会执行归档内的程序。"""
import argparse
from hashlib import file_digest
import json
import os
from pathlib import Path
import shutil
import tarfile
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
ASSET = 'https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/288366523'
NAME = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'
SIZE = 163002883
SHA256 = '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e'
FILES = {'model.int8.onnx', 'tokens.txt'}


def sha(path):
    with path.open('rb') as src:
        return file_digest(src, 'sha256').hexdigest()


def download(path):
    request = urllib.request.Request(ASSET, headers={'Accept': 'application/octet-stream', 'User-Agent': 'tongshi-local-asr'})
    with urllib.request.urlopen(request, timeout=90) as source, path.open('xb') as target:
        if source.status != 200 or not source.url.startswith('https://'):
            raise ValueError('下载中断，请使用 --archive 指定本地官方发布包')
        while block := source.read(1024 * 1024):
            if target.tell() + len(block) > SIZE:
                raise ValueError('下载大小异常')
            target.write(block)


def install(archive, destination, staging):
    if archive.stat().st_size != SIZE or sha(archive) != SHA256:
        raise ValueError('发布包长度或 SHA-256 不符，请重新取得官方原件')
    staging.mkdir()
    with tarfile.open(archive, 'r|bz2') as tar:
        for member in tar:
            name = member.name.rsplit('/', 1)[-1]
            if name not in FILES:
                continue
            if not member.isfile() or member.size <= 0 or member.size > 320 * 1024 * 1024:
                raise ValueError('模型文件类型或长度异常')
            with tar.extractfile(member) as src, (staging / name).open('xb') as dst:
                shutil.copyfileobj(src, dst)
    if set(p.name for p in staging.iterdir()) != FILES:
        raise ValueError('未找到完整模型和词表')
    hashes = {name: sha(staging / name) for name in sorted(FILES)}
    if destination.exists():
        if not all((destination / name).is_file() and sha(destination / name) == hv for name, hv in hashes.items()):
            raise ValueError('目标目录已存在其他版本，已保留原文件，请另选 --lab')
    else:
        staging.rename(destination)
    print(json.dumps(hashes, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lab', type=Path, default=HERE.parents[2] / 'voice-lab')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--archive', type=Path, help='已取得的官方 tar.bz2 文件')
    mode.add_argument('--download', action='store_true', help='核对授权后从官方 GitHub 获取固定版本')
    args = parser.parse_args()
    root = Path(os.getenv('ASR_MODEL_DIR', args.lab.resolve() / 'models')).resolve()
    dest = Path(os.getenv('ASR_SENSEVOICE_DIR', root / 'sensevoice')).resolve()
    dest.parent.mkdir(exist_ok=True, parents=True)
    try:
        with tempfile.TemporaryDirectory(dir=dest.parent, prefix='.install-') as stage:
            archive = args.archive or Path(stage) / (NAME + '.tar.bz2')
            if args.download:
                download(archive)
            install(archive, dest, Path(stage) / 'new')
    except (OSError, tarfile.TarError, ValueError) as exc:
        raise SystemExit('未安装。' + (str(exc) if isinstance(exc, ValueError) else type(exc).__name__ + '，请检查发布包、网络和目录权限。'))
