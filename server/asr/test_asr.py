"""本地接口及真实 ffmpeg 回归。替身仅用于验证协议，绝不作为识别成绩。"""
import http.client
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import asr_server as a


class FakeSense:
    def create_stream(self):
        return SimpleNamespace(accept_waveform=self.accept_waveform)

    def accept_waveform(self, rate, samples):
        assert rate == 16000 and samples.dtype == 'float32' and samples.ndim == 1

    def decode_stream(self, stream):
        stream.result = SimpleNamespace(text='我没有登记。', lang='<|zh|>')


class ASRTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root = Path(cls.temp.name)
        if os.getenv('ASR_TEST_TCP') != '1':
            return
        cls.httpd = a.ThreadingHTTPServer((a.HOST, 0), a.Handler)
        cls.addClassCleanup(cls.httpd.server_close)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.httpd.shutdown)

    def setUp(self):
        self.enterContext(patch.multiple(a, engine='sensevoice', recognizer=FakeSense(),
                           whisper=None, WHISPER=self.root / 'missing', SENSE=self.root / 'missing'))

    def call(self, route, body=None, length=None):
        if not hasattr(self, 'httpd'):
            # 真实 HTTP 报文经过 BaseHTTPRequestHandler，传输层替换为内存流。
            method = 'GET' if body is None else 'POST'
            size = len(body or b'') if length is None else length
            line = f'{method} {route} HTTP/1.0\r\nContent-Length: {size}\r\n\r\n'
            source = io.BytesIO(line.encode() + (body or b''))
            output = io.BytesIO()
            sock = SimpleNamespace(makefile=lambda *args: source, settimeout=lambda _: None,
                                   sendall=output.write)
            a.Handler(sock, ('127.0.0.1', 0), None)
            output.seek(0)
            response = http.client.HTTPResponse(SimpleNamespace(makefile=lambda *args: output))
            response.begin()
            return response.status, json.loads(response.read())
        conn = http.client.HTTPConnection(*self.httpd.server_address, timeout=10)
        try:
            conn.request('GET' if body is None else 'POST', route, body,
                         {} if length is None else {'Content-Length': str(length)})
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def tone(self, ext, seconds=1):
        path = self.root / ('sample.' + ext)
        subprocess.run([a.FFMPEG, '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                        f'sine=frequency=480:duration={seconds}', '-ac', '2', '-y', str(path)],
                       check=True, timeout=15)
        return path

    def test_health(self):
        status, data = self.call('/health')
        self.assertEqual((status, data['engine'], data['whisper_loaded']), (200, 'sensevoice', False))
        self.assertEqual(self.call('/other')[0], 404)

    def test_input_bounds(self):
        self.assertEqual(self.call('/asr', b'')[0], 400)
        self.assertEqual(self.call('/asr', b'x', a.MAX_BYTES + 1)[0], 413)
        self.assertEqual(self.call('/asr?engine=x', b'x')[0], 400)
        self.assertEqual(self.call('/asr?engine=whisper', b'x')[0], 503)
        self.assertEqual(self.call('/wrong', b'x')[0], 404)

    def test_strict_missing(self):
        with patch.dict(os.environ, ASR_REQUIRE_SENSEVOICE='1'), patch.object(a, 'ensure_whisper') as w:
            with self.assertRaises(a.Unavailable):
                a.load_engine()
            w.assert_not_called()

    def test_local_whisper_only(self):
        with self.assertRaises(a.Unavailable):
            a.ensure_whisper()
        folder = self.root / 'tiny'
        folder.mkdir(exist_ok=True)
        for name in ['model.bin', 'tokenizer.json']:
            (folder / name).touch()
        from unittest.mock import Mock
        factory = Mock()
        with patch.object(a, 'WHISPER', folder), patch.dict(sys.modules, faster_whisper=SimpleNamespace(WhisperModel=factory)):
            a.ensure_whisper()
            self.assertTrue(factory.call_args.kwargs['local_files_only'])
            self.assertEqual(factory.call_args.args[0], str(folder.resolve()))

    def test_bad_checksum(self):
        folder = self.root / 'bad'
        folder.mkdir(exist_ok=True)
        for name in ['model.int8.onnx', 'tokens.txt']:
            (folder / name).write_bytes(b'not-a-model')
        with patch.dict(os.environ, ASR_REQUIRE_SENSEVOICE='1', ASR_MODEL_SHA256='0'*64), patch.object(a, 'SENSE', folder):
            with self.assertRaises(a.Unavailable) as caught:
                a.load_engine()
            self.assertIn('SHA-256', str(caught.exception.__cause__))

    def test_polarity_scoring(self):
        import benchmark
        for lang, text, expected in benchmark.SAMPLES + benchmark.VALIDATION:
            self.assertEqual(benchmark.negative(text), expected, text)
        self.assertTrue(benchmark.negative("I don't need help."))
        self.assertFalse(benchmark.negative('I noticed it.'))

    def test_silence_and_leading_context(self):
        with patch.object(a, 'decode_audio', return_value=a.np.zeros(16000,dtype='float32')):
            self.assertEqual(a.transcribe(None)['text'], '')
        speech=a.np.ones(16000,dtype='float32') * 0.05
        with patch.object(a, 'decode_audio', return_value=speech), patch.object(a, 'decode_sense', return_value=SimpleNamespace(text='测试',lang='zh')) as run:
            self.assertEqual(a.transcribe(None)['text'], '测试')
            padded=run.call_args.args[1]
            self.assertEqual(len(padded),20160)
            a.np.testing.assert_array_equal(padded[2560:-1600],speech)
            self.assertEqual(a.np.count_nonzero(padded[:2560]),0)
            self.assertEqual(a.np.count_nonzero(padded[-1600:]),0)

    def test_busy(self):
        with a.slots, a.slots:
            self.assertEqual(self.call('/asr', b'busy')[0], 503)

    def test_cleanup(self):
        paths = []
        def fail(path, selected):
            paths.append(path)
            raise RuntimeError('private error details')
        with patch.object(a, 'transcribe', fail):
            status, data = self.call('/asr', b'opaque')
        self.assertEqual(status, 500)
        self.assertNotIn('private', data['message'])
        self.assertFalse(paths[0].exists())

    def test_decode_limits(self):
        self.assertTrue(shutil.which(a.FFMPEG), 'ASR_FFMPEG missing')
        self.assertEqual(self.call('/asr', b'broken')[0], 422)
        self.assertEqual(self.call('/asr', self.tone('wav', 66).read_bytes())[0], 422)

    def test_formats_real_decode_fake_model(self):
        for ext in ('webm', 'mp4', 'ogg', 'wav'):
            with self.subTest(ext=ext):
                path = self.tone(ext)
                start = time.perf_counter()
                samples = a.decode_audio(path)
                print(f'{ext} decode: {(time.perf_counter()-start)*1000:.1f} ms, {samples.size} samples')
                self.assertLess(abs(samples.size - 16000), 800)
                status, data = self.call('/asr', path.read_bytes())
                self.assertEqual(status, 200)
                self.assertEqual(data, dict(engine='sensevoice', language='zh', text='我没有登记。', probability=None))

    def test_explicit_whisper(self):
        fake = SimpleNamespace(transcribe=lambda samples, **kw: ([SimpleNamespace(text='I do not agree.')],
                                   SimpleNamespace(language='en', language_probability=.95)))
        with patch.object(a, 'whisper', fake):
            status, data = self.call('/asr?engine=whisper', self.tone('webm').read_bytes())
        self.assertEqual((status, data['engine'], data['text']), (200, 'whisper', 'I do not agree.'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
