/** Ready means the active worker verified this page's complete public shell. */
export function prepareOffline(onReady: (ready: boolean) => void): () => void {
  onReady(false);
  if (!import.meta.env.PROD || !window.isSecureContext || !('serviceWorker' in navigator)) return () => {};

  const workers = navigator.serviceWorker;
  const script = new URL('/sw.js', location.origin).href;
  const listeners = new AbortController();
  const { signal } = listeners;
  let registration: ServiceWorkerRegistration | undefined;
  let cancelCheck = () => {};

  function check() {
    cancelCheck();
    if (signal.aborted) return;
    // A hard reload can bypass the controller. Check the actual active worker,
    // never accept a waiting install or assume registration implies readiness.
    const worker = registration?.active;
    if (!worker || worker.scriptURL !== script || worker.state !== 'activated') {
      onReady(false);
      return;
    }
    const entries = [new URL(import.meta.url).pathname];
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]')) {
      const url = new URL(link.href);
      if (url.origin === location.origin && url.pathname.startsWith('/assets/') && !url.pathname.startsWith('/assets/CompanionBody-')) entries.push(url.pathname);
    }
    const { port1, port2 } = new MessageChannel();
    let timer = window.setTimeout(() => finish(false), 10000);
    const close = () => {
      clearTimeout(timer);
      port1.close();
    };
    cancelCheck = close;
    function finish(ready: boolean) {
      close();
      if (cancelCheck !== close) return;
      if (!signal.aborted) onReady(ready && worker === registration?.active);
    }
    port1.onmessage = ({ data }) => {
      if (signal.aborted || cancelCheck !== close) return;
      if (data === 'repairing') {
        onReady(false);
        clearTimeout(timer);
        timer = window.setTimeout(() => finish(false), 120000);
      } else finish(data === true);
    };
    try {
      worker.postMessage({ type: 'tongshi:offline-check', entries, repair: navigator.onLine }, [port2]);
    } catch {
      finish(false);
    }
  }

  function watchInstall() {
    const worker = registration?.installing ?? registration?.waiting ?? registration?.active;
    worker?.addEventListener('statechange', check, { signal });
    check();
  }

  async function start() {
    try {
      // An existing registration is usable even when fetching sw.js fails offline.
      const existing = await workers.getRegistration('/');
      if (signal.aborted) return;
      const current = existing?.active ?? existing?.waiting ?? existing?.installing;
      if (current && current.scriptURL !== script) return;
      const reg = existing ?? await workers.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      if (signal.aborted) return;
      if (registration !== reg) {
        registration = reg;
        reg.addEventListener('updatefound', watchInstall, { signal });
      }
      watchInstall();
      if (existing && navigator.onLine && !reg.installing) void reg.update().catch(() => {});
    } catch {
      if (!signal.aborted) onReady(false);
    }
  }

  workers.addEventListener('controllerchange', check, { signal });
  window.addEventListener('online', start, { signal });
  window.addEventListener('offline', check, { signal });
  window.addEventListener('pageshow', check, { signal });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); }, { signal });
  void start();
  return () => {
    listeners.abort();
    cancelCheck();
  };
}
