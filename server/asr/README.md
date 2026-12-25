# 通事语音服务手册

手机浏览器录音，网站的 Node 接口验证登录状态，转交同机的 Python 进程解码与识别。模型由服务器在本地运行。手机仍需连到网站。手机断网后请用同网址的双语问句。录音不会加入浏览器离线缓存。Python 用临时文件解码，请求完成后清除。请仅用授权的虚构音频做测试。

## 准备一次

在项目根目录使用 64 位 Python 3.12、Node.js 24 和可用的 FFmpeg。下例适用于 Windows PowerShell。默认使用项目上一级的 `voice-lab` 存放环境和模型。也可在各命令中统一增加 `--lab` 指向独立目录。已安装受信任的 FFmpeg 且可从命令行调用时可直接运行。其他情形请将 `ASR_FFMPEG` 设为该程序的绝对路径。

```powershell
$env:ASR_FFMPEG=(Get-Command ffmpeg.exe).Source
py -3.12 -B server/asr/manage.py install
```

安装脚本使用独立虚拟环境，从 PyPI 安装 NumPy 2.3.5 和 sherpa-onnx 1.13.8。离线依赖可在 `install` 后加 `--wheels <目录>`。不要把个人虚拟环境当作分发包。

### 模型文件

此候选使用阿里巴巴集团 FunASR 的 [SenseVoiceSmall](https://github.com/FunAudioLLM/SenseVoice) 及 [k2-fsa / sherpa-onnx 公开转换版](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)。原模型、转换版、运行库和 FFmpeg 各有许可。团队需按用途核对 [FunASR 模型许可](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) 与各组件授权，特别是对外服务、再分发和署名要求。交接包不附权重、二进制依赖和音频。安装脚本不会替使用方同意协议。

确认可用于本次测试后，二选一。第一条从官方 GitHub 发行资产下载，第二条读取手头已有的同一官方归档。

```powershell
py -3.12 -B server/asr/prepare_model.py --download
# 已有原件可用下面这条
py -3.12 -B server/asr/prepare_model.py --archive ../voice-lab/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2
```

[官方文件](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2)的资产 ID 为 288366523，长度为 163002883 字节。归档 SHA-256 为 `7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e`。校验成功后只读取 `model.int8.onnx` 与 `tokens.txt` 两个普通文件，放入 `../voice-lab/models/sensevoice/`。原目录存在不同文件时保留原件。安装失败时请核对下载完整性与目标位置。

## 运行

```powershell
py -3.12 -B server/asr/manage.py check
py -3.12 -B server/asr/manage.py start
```

`check` 使用一秒静音预热后退出。`start` 启动 Python 服务，保持窗口打开。另开终端执行 `Invoke-RestMethod http://127.0.0.1:8790/health`，核对 `ready`、`sensevoice` 为真。然后双击 `start.bat` 启动网页，在工作台选择语音输入。结束时在两个窗口分别按 Ctrl+C。不要把识别进程暴露到公网。

- Node 和 Python 默认都用 8790。变更端口时，为 Node 在 `.env.local` 里、为 Python 在启动环境里同设 `ASR_PORT`。Python 不读取网站的 `.env.local`。自定义路径可设置 `ASR_MODEL_DIR` 或 `ASR_SENSEVOICE_DIR`，建议绝对路径。`ASR_MODEL_SHA256` 可指定模型文件哈希，区别于压缩包哈希。
- 录音最长 60 秒，Python 限制为 24 MiB 和 65 秒，忙时返回提示。先核对转写，特别是没、不、证件种类、数字和日期，再手动提交。对方提出翻译或语种不支持时应改用适合的沟通方式。无可核实置信度时界面不显示虚构百分比。
- 自动识别选择 SenseVoice，候选语种为普通话、粤语、英语、日语和韩语。本轮合成评测只涵盖普通话和英语。翻译器显式选择其他语种时使用可选的本机 Whisper。须在 `install` 和 `start` 使用 `--whisper` 并自行准备兼容模型及词表，默认目录 `../voice-lab/models/whisper-tiny`。未验证该模型，未安装时返回提示。文本翻译和播报另有各自的服务依赖。

## 用隔离站演练

完成上述依赖与模型安装后，在项目根目录运行 `node scripts/release.mjs --check`，再运行 `node scripts/local-lab.mjs --voice`。如使用非默认路径，先将 `TONGSHI_SPEECH_LAB` 设为包含 `venv` 和 `models` 的目录。程序会用独立的回环端口启动语音服务，确认就绪后再启动网站。打开 `http://127.0.0.1:18787/`。若语音未就绪，网站仍能使用文字。窗口内输入 `stop` 并回车会关闭本次测试。此模式不调用在线模型。

## 复测

```powershell
$env:ASR_TEST_TCP='1'
py -3.12 -B server/asr/manage.py test
Remove-Item Env:ASR_TEST_TCP
py -3.12 -B server/asr/benchmark.py synth
& ../voice-lab/venv/Scripts/python.exe -B -X utf8 server/asr/benchmark.py bench
& ../voice-lab/venv/Scripts/python.exe -B -X utf8 server/asr/benchmark.py bench --noise
py -3.12 -B server/asr/benchmark.py synth --validation
& ../voice-lab/venv/Scripts/python.exe -B -X utf8 server/asr/benchmark.py bench --validation
& ../voice-lab/venv/Scripts/python.exe -B -X utf8 server/asr/benchmark.py bench --validation --noise
& ../voice-lab/venv/Scripts/python.exe -B -X utf8 server/asr/loopback.py
```

1. `test` 用模拟识别器和真实 FFmpeg 验证协议与异常，12 项独立测试。录音按钮的测试见 `test_voice.mjs`，随 `pnpm run verify` 执行。
2. `synth` 用 Windows 系统 SAPI 的中文和英文离线音色生成 20 条虚构短句。已存在时复用原样本，跳过此命令。`bench` 对每句识别三次，`--noise` 加固定随机种子的白噪声，整段均方根信噪比约 12 dB。`--validation` 在单独的 validation 目录中生成或读取另外 20 句，用于独立验收。输出逐行 JSON。忽略标点、空格和大小写，保留数字。任何全文、语种或否定词规则不符都会返回非零。保留输出供人工逐句核查，数字书写形式变化也会被严格计为不相同。
3. `loopback.py` 在本机随机端口启动临时 Node 服务和真实识别进程，使用临时演示账号，把四条正反例各转为四种音频格式，经网站 `/api/asr` 路径逐条验证。测试只打印合成结果，不打印登录令牌。不要将真实警情放入样本目录。现场测试还要单独记录麦克风、口音、网络、延迟以及听错或漏听的情况。
