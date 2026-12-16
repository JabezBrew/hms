import { setTimeout as delay } from 'node:timers/promises'

// Run in the service worker, whose network and performance timeline are
// independent of the page. Only aggregate the canonical shell refresh.
function measureShell({ shell, since }) {
  const start = performance.now()
  const entries = performance.getEntriesByName(shell, 'resource')
    .filter(entry => entry.initiatorType === 'fetch' && entry.startTime >= since)
  return {
    clock: performance.timeOrigin,
    start,
    requests: entries.length,
    duration: entries[0]?.duration,
  }
}

async function readTiming(worker, options, deadline) {
  let timer
  try {
    return await Promise.race([
      worker.evaluate(measureShell, options),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Worker timing unavailable')), deadline - performance.now())
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function observeWorkerShell(context, origin, timeoutMs = 5000) {
  const workers = context.serviceWorkers().filter(worker => worker.url() === origin + '/hms-static-sw.js')
  if (workers.length !== 1) throw new Error('Expected one active HMS worker')
  const [worker] = workers
  const shell = origin + '/index.html'
  const initial = await readTiming(worker, { shell, since: 0 }, performance.now() + timeoutMs)
  return async () => {
    // The cached response can finish before background revalidation. Ignore
    // the install fetch and never substitute timing from a restarted worker.
    const deadline = performance.now() + timeoutMs
    while (performance.now() < deadline) {
      const { clock, requests, duration } = await readTiming(worker, { shell, since: initial.start }, deadline)
      if (clock !== initial.clock) throw new Error('Worker restarted during measurement')
      if (requests === 0) {
        await delay(25)
        continue
      }
      if (requests !== 1 || !Number.isFinite(duration) || duration < 0) {
        throw new Error('Invalid worker shell measurement')
      }
      return { requests, duration_ms: duration }
    }
    throw new Error('Missing worker shell measurement')
  }
}
