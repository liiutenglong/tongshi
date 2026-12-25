import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// 与 interaction.mjs 相同，直接执行项目的 TS。每例独立模块、事件和虚拟时间。
const compiled = new Map();
const flush = () => new Promise(resolve => setImmediate(resolve));
const health = '/api/health';
const cancel = 'tongshi:cancel-recording';

function fixture(online = true) {
  let now = 0, id = 0;
  const timers = new Map();
  const schedule = (fn, ms) => {
    timers.set(++id, { at: now + ms, fn });
    return id;
  };
  const clear = key => timers.delete(key);
  async function advance(ms) {
    await flush();
    const end = now + ms;
    for (;;) {
      const [first] = [...timers].sort((a, b) => a[1].at - b[1].at);
      if (!first || first[1].at > end) break;
      assert.ok(first[1].at >= now, '过期计时器未清除');
      now = first[1].at;
      clear(first[0]);
      first[1].fn();
      await flush();
    }
    now = end;
  }

  const window = Object.assign(new EventTarget(), { location: new URL('https://app.invalid/') });
  const document = Object.assign(new EventTarget(), {
    hidden: false, visibilityState: 'visible', documentElement: { dataset: {} },
  });
  const navigator = { onLine: online };
  const fire = (type, target = window) => target.dispatchEvent(new Event(type));
  function hide(hidden) {
    document.hidden = hidden;
    document.visibilityState = hidden ? 'hidden' : 'visible';
    fire('visibilitychange', document);
  }

  const requests = [];
  // 这个 fetch 不访问网络，也故意不自动服从 abort，便于模拟迟到的响应和卡住的响应体。
  function fetch(path, { cache, signal } = {}) {
    return new Promise((resolve, reject) => {
      function reply(body, init, url = new URL(path, window.location).href) {
        const res = new Response(body, init);
        Object.defineProperty(res, 'url', { value: url });
        resolve(res);
      }
      const json = (data, status = 200, url) => reply(JSON.stringify(data), { status }, url);
      requests.push({ path, signal, cache, reply, json, reject });
    });
  }

  const scope = {
    window, document, navigator, fetch, URL, Event, TextDecoder, AbortController,
    Date: { now: () => now }, setTimeout: schedule, clearTimeout: clear,
    AbortSignal: {
      any: signals => AbortSignal.any(signals),
      timeout(ms) {
        const ac = new AbortController();
        schedule(() => ac.abort(), ms);
        return ac.signal;
      },
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    Audio: class { dataset = {}; async play() {} pause() {} },
  };
  const modules = new Map();
  function load(name) {
    if (modules.has(name)) return modules.get(name);
    if (!compiled.has(name)) {
      const source = readFileSync(new URL('../src/lib/' + name + '.ts', import.meta.url), 'utf8');
      compiled.set(name, ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      } }).outputText);
    }
    const exports = {};
    modules.set(name, exports);
    runInNewContext(compiled.get(name), { ...scope, exports, require: load }, { filename: name + '.ts' });
    return exports;
  }
  const connection = load('./connection');
  const states = [];
  const watch = (set = s => states.push(s)) => connection.watchConnection(set);
  return {
    connection, session: load('./session'), account: load('./account'), agent: load('./agent'), speech: load('./speech'),
    window, document, navigator, fire, hide, advance, jump: ms => { now += ms; }, timers,
    states, watch, requests, get last() { return requests.at(-1); }, get state() { return states.at(-1); },
  };
}

function stream(request) {
  let writer;
  request.reply(new ReadableStream({ start(controller) { writer = controller; } }),
    { headers: { 'Content-Type': 'text/event-stream' } });
  return {
    write: text => writer.enqueue(new TextEncoder().encode(text)),
    close: () => writer.close(),
  };
}

test('冷启动断网立即取消录音，不探测。offline 事件优先于滞后的 onLine', async () => {
  const f = fixture(false);
  let cancelled = 0;
  f.window.addEventListener(cancel, () => cancelled++);
  const stop = f.watch();
  assert.deepEqual(f.states, ['offline']);
  assert.equal(cancelled, 1);
  f.fire('online'); // 仍为 false
  await f.advance(120000);
  assert.equal(f.requests.length, 0);
  f.navigator.onLine = true;
  f.fire('online');
  const old = f.last;
  assert.equal(f.state, 'checking');
  f.fire('offline'); // onLine 尚未变为 false
  assert.equal(f.state, 'offline');
  assert.equal(cancelled, 2);
  assert.ok(old.signal.aborted);
  old.json({ ok: true, lab: true });
  await f.advance(60000);
  assert.equal(f.state, 'offline');
  assert.equal(f.document.documentElement.dataset.lab, undefined);
  f.fire('online');
  f.last.json({ ok: true });
  await flush();
  assert.equal(f.state, 'up');
  f.navigator.onLine = false;
  f.fire('focus');
  assert.equal(f.state, 'offline');
  assert.equal(cancelled, 3);
  stop();
});

test('单次健康检查保留地址、不缓存和 lab 标记，健康时没有轮询', async () => {
  for (const voice of [false, true]) {
    const f = fixture();
    assert.equal(f.requests.length, 0);
    const stop = f.watch();
    assert.deepEqual(f.states, ['checking']);
    assert.equal(f.last.path, health);
    assert.equal(f.last.cache, 'no-store');
    f.last.json({ ok: true, lab: true, voice });
    await f.advance(600000);
    f.hide(true); f.hide(false); f.fire('focus'); f.fire('online'); f.fire('pageshow');
    assert.equal(f.document.documentElement.dataset.lab, voice ? 'voice' : 'text');
    assert.deepEqual(f.states, ['checking', 'up']);
    assert.equal(f.requests.length, 1);
    assert.equal(f.timers.size, 0);
    stop();
    const diagnosis = f.session.checkServer();
    f.last.json({ ok: false });
    assert.equal(await diagnosis, false);
  }
});

test('一次失败只是 slow，确认后 down，按 15/30/60 秒退避并在成功后停止', async () => {
  const f = fixture();
  const stop = f.watch();
  f.last.json({ ok: true }, 502);
  await f.advance(1999);
  assert.deepEqual(f.states, ['checking', 'slow']);
  assert.equal(f.requests.length, 1);
  await f.advance(1);
  f.last.json({ ok: false });
  await flush();
  assert.equal(f.state, 'down');
  for (const delay of [15000, 30000, 60000, 60000]) {
    const previous = f.last;
    await f.advance(delay - 1);
    assert.equal(f.last, previous);
    await f.advance(1);
    assert.notEqual(f.last, previous);
    assert.equal(f.last.path, health);
    f.last.reject(new TypeError('unreachable'));
  }
  await f.advance(60000);
  f.last.json({ ok: true });
  await f.advance(300000);
  assert.deepEqual(f.states, ['checking', 'slow', 'down', 'up']);
  assert.equal(f.requests.length, 7);
  assert.equal(f.timers.size, 0);
  stop();
});

test('初检 3 秒，二次检查可用足 8 秒；旧响应不影响复查', async () => {
  const f = fixture();
  const stop = f.watch();
  const old = f.last;
  await f.advance(2999);
  assert.equal(f.state, 'checking');
  await f.advance(1);
  assert.equal(f.state, 'slow');
  assert.ok(old.signal.aborted);
  await f.advance(2000);
  old.json({ ok: true, lab: true });
  await f.advance(7999);
  assert.equal(f.state, 'slow');
  assert.ok(!f.last.signal.aborted);
  f.last.json({ ok: true });
  await f.advance(100000);
  assert.deepEqual(f.states, ['checking', 'slow', 'up']);
  assert.equal(f.document.documentElement.dataset.lab, undefined);
  stop();
});

for (const secondTimeout of [8000, 13000]) {
  test(`同时启动健康检查和分析，3 秒和 ${secondTimeout / 1000} 秒超时，15 秒完整 SSE 清除 down`, async () => {
    const f = fixture();
    const stop = f.watch();
    const events = [];
    const task = f.agent.runAgent('sample', 'mock', event => events.push(event.type));
    const sse = stream(f.last);
    sse.write('data: {"type":"step","name":"start"}\n\n');
    await f.advance(3000);
    assert.equal(f.state, 'slow');
    await f.advance(2000);
    assert.equal(f.last.path, health);
    await f.advance(secondTimeout - 5000 - 1);
    assert.equal(f.state, 'slow');
    assert.ok(!f.last.signal.aborted);
    await f.advance(1);
    if (secondTimeout === 8000) f.last.reject(new DOMException('timeout', 'TimeoutError'));
    else assert.ok(f.last.signal.aborted);
    await flush();
    assert.equal(f.state, 'down');
    await f.advance(15000 - secondTimeout);
    sse.write('data: {"type":"result","data":{},"articles":[]}\r\n\r\ndata: {"type":"do');
    sse.write('ne"}\r\n\r\n');
    await flush();
    assert.equal(f.state, 'up'); // 不必等 TCP 关闭
    sse.close();
    await task;
    await f.advance(180000);
    assert.deepEqual(events, ['step', 'result', 'done']);
    assert.deepEqual(f.states, ['checking', 'slow', 'down', 'up']);
    assert.deepEqual(f.requests.map(r => r.path), [health, '/api/analyse', health]);
    stop();
  });
}

test('30 秒完整 JSON 跨过两次超时，第三次健康检查的失败不能覆盖成功', async () => {
  const f = fixture();
  const stop = f.watch();
  const task = f.agent.runChatFallback({}, 'mock');
  const original = f.last;
  await f.advance(30000);
  assert.deepEqual(f.requests.map(r => r.path), [health, '/api/chat?stream=0', health, health]);
  assert.equal(f.state, 'down');
  original.json({ ok: true, events: [{ type: 'chat', data: {} }, { type: 'done' }] });
  await task;
  assert.equal(f.state, 'up');
  f.last.reject(new Error('unreachable'));
  await f.advance(180000);
  assert.deepEqual(f.states, ['checking', 'slow', 'down', 'up']);
  assert.equal(f.requests.length, 4);
  stop();
});

test('工作台可先发起配置请求。成功阻止旧检查降级，仍允许有效的 lab 识别', async () => {
  for (const result of ['failure', 'timeout', 'lab']) {
    const f = fixture();
    const config = f.agent.getAgentConfig('mock');
    const first = f.last;
    const stop = f.watch();
    assert.equal(first.path, '/api/agent');
    first.json({ active: { configured: false } });
    await config;
    assert.equal(f.state, 'up');
    if (result === 'failure') f.last.reject(new Error('unavailable'));
    if (result === 'lab') f.last.json({ ok: true, lab: true, voice: true });
    await f.advance(180000);
    assert.deepEqual(f.states, ['checking', 'up']);
    assert.equal(f.document.documentElement.dataset.lab, result === 'lab' ? 'voice' : undefined);
    assert.equal(f.requests.length, 2);
    assert.equal(f.timers.size, 0);
    stop();
  }
});

test('复查中登录成功立即恢复，过期的健康响应和超时都不能再降级', async () => {
  const f = fixture();
  const stop = f.watch();
  await f.advance(5000);
  const second = f.last;
  const login = f.session.login('sample', 'mock');
  assert.equal(f.last.path, '/api/login');
  f.last.json({ token: 'mock', user: {} });
  await login;
  assert.equal(f.state, 'up');
  await f.advance(8000);
  second.json({ ok: false });
  await f.advance(60000);
  assert.deepEqual(f.states, ['checking', 'slow', 'up']);
  assert.equal(f.requests.length, 3);
  stop();
});

test('业务请求自己的超时仍有效，过期配置不会报 up，下一次成功立即恢复', async () => {
  const f = fixture();
  const stop = f.watch();
  const expired = f.agent.getAgentConfig('mock');
  const old = f.last;
  await f.advance(13000);
  assert.ok(old.signal.aborted);
  old.json({ active: { configured: true } });
  await expired;
  assert.equal(f.state, 'down');
  const next = f.agent.getAgentConfig('mock');
  f.last.json({ active: { configured: true } });
  await next;
  assert.equal(f.state, 'up');
  stop();
});

test('漏发断网事件时，同站请求马上按 onLine=false 处理，恢复前的响应不算数', async () => {
  const f = fixture();
  let cancelled = 0;
  f.window.addEventListener(cancel, () => cancelled++);
  const stop = f.watch();
  f.last.json({ ok: true });
  await flush();
  f.navigator.onLine = false;
  const old = f.agent.getAgentConfig('mock');
  const request = f.last;
  assert.equal(f.state, 'offline');
  assert.equal(cancelled, 1);
  f.navigator.onLine = true;
  f.fire('online');
  request.json({ active: { configured: true } });
  await old;
  assert.equal(f.state, 'checking');
  f.last.json({ ok: true });
  await flush();
  assert.equal(f.state, 'up');
  stop();
});

for (const [path, start, result] of [
  ['/api/account', f => f.account.getAccount('mock'), { user: {} }],
  ['/api/analyse?stream=0', f => f.agent.runAgentFallback('sample', 'mock'), { ok: true, events: [{ type: 'done' }] }],
  ['/api/chat?stream=0', f => f.agent.runChatFallback({}, 'mock'), { ok: true, events: [{ type: 'done' }] }],
  ['/api/translate', f => f.agent.translateText('sample', 'en', 'mock'), { text: 'sample' }],
  ['/api/asr?engine=whisper', f => f.agent.transcribeAudio(new Blob(), 'mock', 'whisper'), { text: 'sample' }],
  ['/api/tts', f => f.speech.speak('sample', 'zh-CN')],
]) {
  test(path + ' 验证成功从 down 恢复，无业务重发', async () => {
    const f = fixture();
    const stop = f.watch();
    await f.advance(13000);
    assert.equal(f.state, 'down');
    const task = start(f);
    assert.equal(f.last.path, path);
    if (result) f.last.json(result);
    else f.last.reply('sample', { headers: { 'Content-Type': 'audio/mpeg' } });
    await task;
    await flush();
    assert.equal(f.state, 'up');
    f.speech.stopSpeaking();
    await f.advance(180000);
    assert.deepEqual(f.requests.map(r => r.path), [health, health, path]);
    stop();
  });
}

test('失败、无效响应、未完成的结果和跨站跳转不能报 up，保留 401 处理', async () => {
  const f = fixture();
  const stop = f.watch();
  await f.advance(3000);
  let expired = 0;
  f.window.addEventListener(f.session.AUTH_EXPIRED_EVENT, () => expired++);
  const denied = f.account.getAccount('mock');
  f.last.json({}, 401);
  await assert.rejects(denied, /登录已过期/);
  assert.equal(expired, 1);
  const login = f.session.login('sample', 'mock');
  f.last.json({ message: 'invalid' });
  await assert.rejects(login, /invalid/);
  const bad = f.agent.getAgentConfig('mock');
  f.last.reply('<html>');
  await assert.rejects(bad, /请求失败/);
  const empty = f.agent.getAgentConfig('mock');
  f.last.json({});
  await empty;
  const asr = f.agent.transcribeAudio(new Blob(), 'mock');
  f.last.json({ message: 'invalid' });
  await asr;
  for (const events of [[], [{ type: 'delta' }], [{ type: 'error' }, { type: 'done' }]]) {
    const partial = f.agent.runAgentFallback('sample', 'mock');
    f.last.json({ ok: true, events });
    await partial;
  }
  const redirected = f.agent.getAgentConfig('mock');
  f.last.json({ active: {} }, 200, 'https://other.invalid/api/agent');
  await redirected;
  for (const path of ['https://other.invalid/api/agent', '//other.invalid/api/agent', '/assets/sample']) {
    const foreign = f.connection.fetchApi(path, {});
    f.last.json({}, 200, 'https://app.invalid/api/agent');
    (await foreign).confirm();
  }
  f.speech.speak('sample', 'zh-CN');
  f.last.reply('<html>', { headers: { 'Content-Type': 'text/html' } });
  await flush();
  f.speech.stopSpeaking();
  assert.deepEqual(f.states, ['checking', 'slow']);
  stop();
});

test('SSE 分片中断、错误后 done、调用方取消后到达的完整结果均不恢复', async () => {
  const f = fixture();
  const stop = f.watch();
  await f.advance(3000);
  for (const type of ['delta', 'error', 'incomplete', 'cancel']) {
    const ac = new AbortController();
    const task = f.agent.runChat({}, 'mock', () => {}, ac.signal);
    const sse = stream(f.last);
    if (type === 'cancel') ac.abort();
    else sse.write('data: ' + JSON.stringify({ type }) + '\n\n');
    if (type !== 'delta') sse.write('data: {"type":"done"}\n\n');
    sse.close();
    if (type === 'delta') await assert.rejects(task, /连接中断/);
    else await task;
    assert.equal(f.state, 'slow');
  }
  stop();
});

test('忽略读取 JSON 期间取消的请求、取消录音后的转写和停止播报后的音频', async () => {
  const f = fixture();
  const stop = f.watch();
  await f.advance(3000);
  const ac = new AbortController();
  const json = f.agent.runAgentFallback('sample', 'mock', ac.signal);
  const body = stream(f.last);
  await flush();
  ac.abort();
  body.write('{"ok":true,"events":[{"type":"done"}]}');
  body.close();
  await json;
  const asr = f.agent.transcribeAudio(new Blob(), 'mock');
  f.fire(cancel);
  f.last.json({ text: 'sample' });
  await asr;
  f.speech.speak('sample', 'zh-CN');
  f.speech.stopSpeaking();
  f.last.reply('sample', { headers: { 'Content-Type': 'audio/mpeg' } });
  await flush();
  assert.deepEqual(f.states, ['checking', 'slow']);
  stop();
});

test('同一回调可独立订阅和退订，最后退订清除探测、退避计时器及全部监听', async () => {
  const f = fixture();
  const notify = state => f.states.push(state);
  const first = f.watch(notify);
  const second = f.watch(notify);
  assert.equal(f.requests.length, 1);
  assert.equal(getEventListeners(f.window, 'offline').length, 1);
  first(); first();
  assert.ok(!f.last.signal.aborted);
  await f.advance(3000);
  assert.deepEqual(f.states, ['checking', 'checking', 'slow']);
  const third = f.watch();
  assert.equal(f.state, 'slow');
  assert.equal(f.requests.length, 1);
  second(); third(); third();
  assert.equal(f.timers.size, 0);
  for (const type of ['offline', 'online', 'focus', 'pagehide', 'pageshow', cancel]) {
    assert.equal(getEventListeners(f.window, type).length, 0, type);
  }
  for (const type of ['visibilitychange', 'freeze', 'resume']) {
    assert.equal(getEventListeners(f.document, type).length, 0, type);
  }
  f.fire('offline'); f.fire('online');
  await f.advance(60000);
  assert.equal(f.requests.length, 1);
  const stop = f.watch();
  assert.equal(f.requests.length, 2);
  stop();
  assert.ok(f.last.signal.aborted);
  assert.equal(f.timers.size, 0);
});

for (const boundary of ['offline', 'visibilitychange', 'pagehide', 'freeze', 'unmount']) {
  test(boundary + ' 后恢复只保留新的健康检查，丢弃旧 SSE 和旧检查结果', async () => {
    const f = fixture();
    let stop = f.watch();
    await f.advance(5000);
    const previous = f.last;
    const task = f.agent.runAgent('sample', 'mock', () => {});
    const sse = stream(f.last);
    switch (boundary) {
      case 'offline': f.navigator.onLine = false; f.fire('offline'); break;
      case 'visibilitychange': f.hide(true); break;
      case 'pagehide': f.fire('pagehide'); break;
      case 'freeze': f.fire('freeze', f.document); break;
      case 'unmount': stop(); break;
    }
    assert.ok(previous.signal.aborted);
    await f.advance(20000);
    assert.equal(f.requests.length, 3);
    assert.equal(f.timers.size, 0);
    switch (boundary) {
      case 'offline': f.navigator.onLine = true; f.fire('online'); break;
      case 'visibilitychange': f.hide(false); break;
      case 'pagehide': f.fire('pageshow'); break;
      case 'freeze': f.fire('resume', f.document); break;
      case 'unmount': stop = f.watch(); break;
    }
    f.fire('focus'); f.fire('pageshow'); f.fire('visibilitychange', f.document);
    assert.equal(f.requests.length, 4);
    assert.equal(f.last.path, health);
    const before = [...f.states];
    previous.json({ ok: true, lab: true });
    sse.write('data: {"type":"done"}\n\n');
    sse.close();
    await task;
    await flush();
    assert.deepEqual(f.states, before);
    assert.notEqual(f.state, 'up');
    assert.equal(f.document.documentElement.dataset.lab, undefined);
    f.last.json({ ok: true });
    await flush();
    assert.equal(f.state, 'up');
    stop();
  });
}

test('前台事件可提前结束退避，连续触发共用一次探测，不闪回 checking', async () => {
  const f = fixture();
  const stop = f.watch();
  await f.advance(13000);
  f.fire('focus'); f.fire('online'); f.fire('pageshow');
  assert.equal(f.requests.length, 3);
  assert.equal(f.state, 'down');
  f.last.json({ ok: true });
  await f.advance(300000);
  assert.deepEqual(f.states, ['checking', 'slow', 'down', 'up']);
  assert.equal(f.requests.length, 3);
  stop();
});

test('系统睡眠冻结计时器且响应体卡住，回前台能替换过期探测', async () => {
  const f = fixture();
  const stop = f.watch();
  const old = f.last;
  const stalled = stream(old);
  await flush();
  f.jump(120000);
  f.fire('focus');
  assert.ok(old.signal.aborted);
  assert.equal(f.requests.length, 2);
  stalled.write('{"ok":true,"lab":true}');
  stalled.close();
  await flush();
  assert.equal(f.state, 'checking');
  assert.equal(f.document.documentElement.dataset.lab, undefined);
  f.last.json({ ok: true });
  await f.advance(60000);
  assert.equal(f.state, 'up');
  assert.equal(f.timers.size, 0);
  stop();
});

test('后台启动不发探测，即使漏发 visibilitychange 也可在前台 focus 恢复', async () => {
  const f = fixture();
  f.hide(true);
  const stop = f.watch();
  f.fire('focus');
  await f.advance(60000);
  assert.equal(f.requests.length, 0);
  f.document.hidden = false;
  f.document.visibilityState = 'visible';
  f.fire('focus');
  assert.equal(f.requests.length, 1);
  f.last.json({ ok: true });
  await flush();
  assert.deepEqual(f.states, ['checking', 'up']);
  stop();
});
