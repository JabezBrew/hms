import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isHospitalEdge } from '../src/lib/hospital-edge'

const index = readFileSync('index.html', 'utf8')
let root

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hms-runtime-'))
  mkdirSync(join(root, 'conf.d'))
  mkdirSync(join(root, 'html'))
  copyFileSync('nginx.conf', join(root, 'nginx.conf.template'))
  copyFileSync('public/runtime-config.js', join(root, 'runtime-config.js.template'))
  writeFileSync(join(root, 'index.html.template'), index)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function start(env = {}) {
  // Exercise the container's real renderer without starting an HTTP server.
  const script = readFileSync('start.sh', 'utf8')
    .replaceAll('/etc/nginx', root)
    .replaceAll('/usr/share/nginx/html', join(root, 'html'))
    .replace(/^exec nginx .*$/m, '')
  execFileSync('/bin/sh', ['-e'], {
    cwd: root,
    input: script,
    env: { PATH: '/usr/bin:/bin', ...env },
    stdio: 'pipe',
  })
}

function renderedConfig() {
  const html = readFileSync(join(root, 'html/index.html'), 'utf8')
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelectorAll('script[src$="runtime-config.js"]')).toHaveLength(0)
  expect(doc.querySelectorAll('script:not([src])')).toHaveLength(1)
  const inline = doc.head.querySelector('#hms-runtime-config').textContent
  const legacy = readFileSync(join(root, 'html/runtime-config.js'), 'utf8')

  function evaluate(source) {
    const window = {}
    runInNewContext(source, { window }, { timeout: 1000 })
    expect(Object.isFrozen(window.__HMS_RUNTIME_CONFIG__)).toBe(true)
    return window.__HMS_RUNTIME_CONFIG__
  }
  const config = evaluate(inline)
  expect(evaluate(legacy)).toEqual(config)
  return config
}

describe('container runtime configuration', () => {
  it('keeps all settings identical across the inline and compatibility scripts', () => {
    const hostile = `</script><script>alert("x")</script>&'\\\n\r\t$API_BASE_URL`
    start({
      API_BASE_URL: '/custom',
      HMS_API_MODE: 'rust-v2',
      HMS_HOSPITAL_EDGE: 'true',
      V2_API_BASE_URL: '/custom/v2',
      WS_URL: 'wss://example.test',
      DEFAULT_FACILITY_CODE: hostile,
      MULTI_FACILITY_MODE: 'true',
      RUM_ENABLED: '1',
      OPS_DASHBOARD_HOSTS: 'one.test,two.test',
    })
    expect(renderedConfig()).toEqual({
      apiBaseUrl: '/custom',
      apiMode: 'rust-v2',
      v2ApiBaseUrl: '/custom/v2',
      hospitalEdge: 'true',
      wsUrl: 'wss://example.test',
      defaultFacilityCode: hostile,
      multiFacilityMode: 'true',
      rumEnabled: '1',
      opsDashboardHosts: 'one.test,two.test',
    })
  })

  it('renders fresh defaults on restart without retaining previous settings', () => {
    start({ DEFAULT_FACILITY_CODE: 'OLD', RUM_ENABLED: 'true', HMS_HOSPITAL_EDGE: 'true' })
    const previous = window.__HMS_RUNTIME_CONFIG__
    try {
      window.__HMS_RUNTIME_CONFIG__ = renderedConfig()
      expect(window.__HMS_RUNTIME_CONFIG__.defaultFacilityCode).toBe('OLD')
      expect(isHospitalEdge()).toBe(true)
      start()
      window.__HMS_RUNTIME_CONFIG__ = renderedConfig()
      expect(isHospitalEdge()).toBe(false)
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
    expect(renderedConfig()).toEqual({
      apiBaseUrl: '/api',
      apiMode: 'rust-v2',
      v2ApiBaseUrl: '/api/v2',
      hospitalEdge: '',
      wsUrl: '',
      defaultFacilityCode: '',
      multiFacilityMode: 'false',
      rumEnabled: 'false',
      opsDashboardHosts: '',
    })
  })

  it.each(['', index + index, index.replace('<!--__HMS_RUNTIME_CONFIG__-->', '$&$&')])('refuses a missing or duplicated marker (case %#)', (template) => {
    writeFileSync(join(root, 'index.html.template'), template)
    expect(() => start()).toThrow()
  })
})
