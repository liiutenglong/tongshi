export type Network = 'checking' | 'up' | 'slow' | 'down' | 'offline';

const HEALTH_TIMEOUT = 3000;
const RETRY_TIMEOUT = 8000;
const RETRY_DELAYS = [2000, 15000, 30000, 60000];
const listeners = new Set<(s: Network) => void>();
let state: Network = 'checking';
let failures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let probe: { controller: AbortController; deadline: number } | undefined;
let suspended = false;

// 断网、挂起、卸载才换代。业务请求使用自己的取消和超时信号，可以跨过多次重查。
let generation = 0;
let recordingGeneration = 0;

function recordingCancelled() { recordingGeneration++; }

function sameSiteApi(url: string) {
  try {
    const { origin, pathname } = new URL(url, window.location.origin);
    return origin === window.location.origin && pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

/** 保留 session.checkServer 的单次检查和测试站识别。 */
export async function checkServer(signal?: AbortSignal): Promise<boolean> {
  try {
    signal ??= AbortSignal.timeout(HEALTH_TIMEOUT);
    const res = await fetch('/api/health', { cache: 'no-store', signal });
    if (signal.aborted || !res.ok || (res.url && !sameSiteApi(res.url))) return false;
    const data = await res.json();
    if (signal.aborted) return false;
    if (data?.lab === true) document.documentElement.dataset.lab = data.voice ? 'voice' : 'text';
    return data?.ok === true;
  } catch {
    return false;
  }
}

function publish(next: Network) {
  if (state === next) return;
  state = next;
  for (const notify of listeners) notify(next);
}

function stopChecks() {
  clearTimeout(timer);
  probe?.controller.abort();
  probe = undefined;
}

function offline() {
  if (state === 'offline') return;
  generation++;
  stopChecks();
  failures = 0;
  publish('offline');
  window.dispatchEvent(new Event('tongshi:cancel-recording'));
}

function connected() {
  if (state === 'up') return;
  failures = 0;
  // 已发出的健康检查仍可识别 lab，但不能覆盖本次成功，也不再安排重试。
  if (!probe) clearTimeout(timer);
  publish('up');
}

/** 仅供同站客户端使用。原样转发一次，由调用方验证业务响应后确认。 */
export async function fetchApi(path: string, init: RequestInit) {
  const local = sameSiteApi(path);
  if (local && listeners.size && navigator.onLine === false) offline();
  // 子组件可能在 App 订阅前发起请求，成功时再判断当前是否有订阅。
  const current = generation;
  const audio = recordingGeneration;
  const { signal } = init;
  const res = await fetch(path, init);
  function confirm() {
    if (!local || !listeners.size || current !== generation || signal?.aborted || !res.ok) return;
    if (suspended || state === 'offline' || (res.url && !sameSiteApi(res.url))) return;
    if (path.startsWith('/api/asr') && audio !== recordingGeneration) return;
    if (navigator.onLine === false) return offline();
    connected();
  }
  return { res, confirm };
}

function hidden() {
  return document.hidden || document.visibilityState === 'hidden';
}

function refresh() {
  if (navigator.onLine === false) return offline();
  if (suspended || hidden() || state === 'up') return;
  if (state === 'offline') {
    generation++;
    publish('checking');
  }
  // 系统睡眠可能冻结计时器且没有发出 pagehide，回到前台时只替换已过期的探测。
  if (probe && Date.now() < probe.deadline) return;
  stopChecks();
  const timeout = failures ? RETRY_TIMEOUT : HEALTH_TIMEOUT;
  const controller = new AbortController();
  probe = { controller, deadline: Date.now() + timeout };
  function finish(ok: boolean) {
    if (probe?.controller !== controller) return;
    probe = undefined;
    clearTimeout(timer);
    if (navigator.onLine === false) return offline();
    if (state === 'up') return;
    if (ok) return connected();
    const delay = RETRY_DELAYS[Math.min(failures, RETRY_DELAYS.length - 1)];
    failures++;
    timer = setTimeout(refresh, delay);
    publish(failures === 1 ? 'slow' : 'down');
  }
  // 即使客户端挂起、读取响应体不响应 abort，也能按时结束本轮。
  timer = setTimeout(() => {
    controller.abort();
    finish(false);
  }, timeout);
  void checkServer(controller.signal).then(finish);
}

function visibilityChanged() {
  if (hidden()) suspend();
  else resume();
}

function suspend() {
  suspended = true;
  generation++;
  stopChecks();
  if (navigator.onLine === false) offline();
}

function resume() {
  if (suspended && !hidden()) {
    generation++;
    suspended = false;
  }
  refresh();
}

/** 所有订阅共享一个检查和一个计时器。只有最后一次退订才终止工作。 */
export function watchConnection(set: (s: Network) => void): () => void {
  const notify = (s: Network) => set(s);
  if (!listeners.size) {
    suspended = hidden();
    window.addEventListener('offline', offline);
    window.addEventListener('online', refresh);
    window.addEventListener('focus', resume);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);
    window.addEventListener('tongshi:cancel-recording', recordingCancelled);
    document.addEventListener('visibilitychange', visibilityChanged);
    document.addEventListener('freeze', suspend);
    document.addEventListener('resume', resume);
  }
  if (navigator.onLine === false) offline();
  listeners.add(notify);
  notify(state);
  if (listeners.size === 1) refresh();

  return () => {
    if (!listeners.delete(notify) || listeners.size) return;
    window.removeEventListener('offline', offline);
    window.removeEventListener('online', refresh);
    window.removeEventListener('focus', resume);
    window.removeEventListener('pagehide', suspend);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('tongshi:cancel-recording', recordingCancelled);
    document.removeEventListener('visibilitychange', visibilityChanged);
    document.removeEventListener('freeze', suspend);
    document.removeEventListener('resume', resume);
    generation++;
    stopChecks();
    state = 'checking';
    failures = 0;
    suspended = false;
  };
}
