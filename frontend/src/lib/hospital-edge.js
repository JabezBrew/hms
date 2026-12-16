// Deployment policy only. Reachability never establishes a session, grants
// on-site status or satisfies a guarded request's network-access preflight.
export function isHospitalEdge() {
  const config = globalThis.window?.__HMS_RUNTIME_CONFIG__;
  return config?.hospitalEdge === 'true' && config.apiMode === 'rust-v2'
    && config.apiBaseUrl === '/api' && config.v2ApiBaseUrl === '/api/v2'
    && config.wsUrl === '';
}

// Some workstations report WAN loss even while the hospital LAN works. Share
// one anonymous, uncached liveness check per visible tab during that outage.
// The liveness route checks the process only and doesn't query the database.
export function observeHospitalEdge(setOnline) {
  let timer;
  let pending;

  function cancel() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
  }

  function finish(controller, reachable) {
    if (pending !== controller) return;
    pending = undefined;
    clearTimeout(timer);
    timer = setTimeout(check, reachable ? 30_000 : 5_000);
    setOnline(reachable);
  }

  async function check(event) {
    cancel();
    if (navigator.onLine !== false) {
      setOnline(true);
      return;
    }
    // A WAN-only event must not unmount an active review while a visible
    // workstation checks the LAN. Hidden tabs wait for a fresh check.
    if (document.hidden) {
      if (event?.type === 'offline') setOnline(false);
      return;
    }

    const controller = new AbortController();
    pending = controller;
    timer = setTimeout(() => {
      controller.abort();
      finish(controller, false);
    }, 2000);
    let reachable = false;
    try {
      const response = await fetch('/api/v2/health/alive', {
        mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer',
        redirect: 'error', cache: 'no-store', signal: controller.signal,
      });
      if (response.status === 200 && !response.redirected) {
        const { data } = await response.json();
        reachable = data?.service === 'hms-api' && data.status === 'alive';
      }
    } catch { /* A missing or invalid reply cannot confirm the link. */ }

    finish(controller, reachable);
  }

  if (navigator.onLine === false) setOnline(false);
  window.addEventListener('offline', check);
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', check);
  void check();
  return () => {
    cancel();
    window.removeEventListener('offline', check);
    window.removeEventListener('online', check);
    document.removeEventListener('visibilitychange', check);
  };
}
