import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { protectedRoutes } from './medium-query-evidence.mjs';

// Run the actual setup and workflow functions with in-memory HTTP and metrics.
// No network, application credentials, k6 binary or database is involved.
const source = fs.readFileSync(new URL('../k6-rust-v2-realistic.js', import.meta.url), 'utf8');
const script = new vm.Script(source.replace(/^import .*;$/gm, '').replace(/^export /gm, ''));
const permissions = {
  reception: ['appointment.view'],
  doctor: ['clinical_documentation.view'],
  nurse: ['dashboard.view', 'nursing.task.manage', 'ward.view'],
  lab: ['laboratory.order.manage'],
  pharmacy: ['inventory.view', 'pharmacy.dispense'],
  billing: ['billing.view', 'nhis.claim.manage'],
  admin: ['admin.authority.manage', 'admin.staff.manage'],
};
const roles = Object.keys(permissions);
const marker = 'private-test-marker';
const uuid = (i) => `ff000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
const token = (role) => `${marker}-${role}`;
const patient = { id: uuid(20) };
const snapshot = {
  id: uuid(30),
  generated_at: '2026-12-16T12:00:00.123456Z',
  metrics: [{ value: 1 }],
};

function responseData(route, role) {
  switch (route) {
    case '/api/v2/auth/me':
      return {
        id: uuid(roles.indexOf(role) + 1), facility_id: uuid(10), facility_code: 'HMS',
        permissions: permissions[role], password_change_required: false,
      };
    case '/api/v2/dashboards/snapshot': return snapshot;
    case '/api/v2/wards/board': return [{ admission_id: uuid(40) }];
    case '/api/v2/patients': return [patient];
    case '/api/v2/patients/:id/chronicle': return { patient, notes: [{}] };
    case '/api/v2/patients/:patient_id/clinical/notes': return [{}];
    case '/api/v2/search/omni': return { groups: { patients: [{}] } };
    default: return [];
  }
}

function harness(env = {}, override = () => ({})) {
  const metrics = {};
  const requests = {};
  const logs = [];
  const checks = [];
  class Counter {
    constructor(name) { this.name = name; }
    add(value) { metrics[this.name] = (metrics[this.name] || 0) + Number(value); }
  }
  class Trend extends Counter {
    add(value) { (metrics[this.name] ??= []).push(value); }
  }
  const context = vm.createContext({
    __VU: 1,
    __ITER: 0,
    __ENV: {
      HMS_LOAD_PROFILE: 'medium-ci', HMS_LOAD_DATA_SCALE: 'medium',
      HMS_LOAD_BASE_URL: 'http://127.0.0.1:56789', HMS_LOAD_DEBUG_FAILURES: 'true',
      ...Object.fromEntries(roles.map((role) => [`HMS_LOAD_${role.toUpperCase()}_ACCESS_TOKEN`, token(role)])),
      ...env,
    },
    Counter, Trend, Rate: Counter,
    console: { log: (line) => logs.push(line), error: (line) => logs.push(line) },
    group: (_, run) => run(),
    sleep: () => {},
    check: (_, expectations) => {
      for (const [name, check] of Object.entries(expectations)) checks.push({ name, ok: check() });
    },
    http: {
      request(method, url, body, { tags, headers, redirects }) {
        const { hms_route: route, hms_role: role } = tags;
        assert.equal(redirects, 0);
        assert.equal(method, route === '/api/v2/search/omni' ? 'POST' : 'GET');
        if (role !== 'setup') assert.ok(headers.Authorization === `Bearer ${token(role)}`);
        const target = new URL(url);
        assert.equal(target.origin, 'http://127.0.0.1:56789');
        assert.ok(target.pathname === route.replace(/:(id|patient_id)/, patient.id));
        assert.equal(tags.name, route);
        assert.doesNotMatch(JSON.stringify(tags), /private-test-marker|ff000000|\?/);
        requests[route] = (requests[route] || 0) + 1;
        const data = responseData(route, role);
        return {
          status: 200,
          body: JSON.stringify({ data, meta: { marker } }),
          timings: { duration: route === '/api/v2/dashboards/snapshot' ? 42 : 5 },
          ...override(route, role, data),
        };
      },
    },
  });
  script.runInContext(context);
  const options = vm.runInContext('options', context);
  function run(role, setup, iterations = 1) {
    context.__VU = roles.indexOf(role) + 1;
    for (context.__ITER = 0; context.__ITER < iterations; context.__ITER++) context.staffWorkday(setup);
  }
  return { setup: context.setup, run, metrics, logs, checks, requests, options };
}

test('fixed seven-role run measures actual nurse dashboard latency and every required trend', () => {
  const h = harness();
  const data = h.setup();
  assert.deepEqual(Object.keys(data), ['activeRoles']);
  assert.doesNotMatch(JSON.stringify(data), /ff000000|private-test-marker|fixture/);
  assert.equal(h.metrics.hms_role_accounts_verified, 7);
  assert.deepEqual(Object.keys(h.requests).sort(), ['/api/v2/auth/me', '/api/v2/health/ready']);
  const scenario = h.options.scenarios.staff_workday;
  assert.equal(scenario.executor, 'per-vu-iterations');
  assert.equal(scenario.vus, 7);
  assert.equal(scenario.iterations, 100);
  for (const stat of ['count', 'p(95)', 'p(99)']) assert.ok(h.options.summaryTrendStats.includes(stat));
  for (const tag of ['url', 'error', 'ip']) assert.ok(!h.options.systemTags.includes(tag));
  assert.ok(!('hms_facility' in h.options.tags));
  for (const role of roles) {
    h.run(role, data, scenario.iterations);
    assert.equal(h.metrics[`hms_workflow_${role}`], 100);
    assert.equal(h.options.thresholds[`hms_workflow_${role}`][0], 'count==100');
  }
  const trends = {
    hms_auth_me: 350, hms_patient_list: 300, hms_patient_chronicle: 100, hms_search: 100,
    hms_dashboard_snapshot: 100, hms_ward_board: 100, hms_laboratory: 400,
    hms_inventory: 400, hms_billing: 500,
  };
  for (const [trend, count] of Object.entries(trends)) assert.equal(h.metrics[trend].length, count);
  assert.equal(h.requests['/api/v2/auth/me'], 357);
  assert.equal(h.requests['/api/v2/dashboards/snapshot'], 100);
  assert.equal(h.requests['/api/v2/notifications/counts'], 140);
  assert.equal(h.metrics.hms_dashboard_snapshot_samples, 100);
  assert.ok(h.metrics.hms_dashboard_snapshot.every((ms) => ms === 42));
  const { surfaces } = JSON.parse(fs.readFileSync(new URL(
    '../baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json', import.meta.url
  )));
  assert.deepEqual(h.requests, {
    '/api/v2/health/ready': 1,
    ...Object.fromEntries(protectedRoutes(surfaces).map(({ route, expected }) => [route, expected])),
  });
  assert.equal(h.checks.length, 3798);
  assert.equal(Object.values(h.requests).reduce((sum, n) => sum + n, 0), h.checks.length);
  assert.ok(h.checks.every((check) => check.ok));
  assert.doesNotMatch(JSON.stringify([h.logs, h.checks]), /private-test-marker|ff000000|\?/);
});

test('medium-ci refuses non-loopback targets, scaled budgets, workflow omissions and writes', () => {
  for (const env of [
    { HMS_LOAD_BASE_URL: 'https://invalid.example' }, { HMS_LOAD_BASE_URL: 'http://127.0.0.1:1@invalid.example' },
    { HMS_LOAD_DATA_SCALE: 'small' }, { HMS_LOAD_HOSTS: 'ignored=invalid.example' },
    { HMS_LOAD_BUDGET_MULTIPLIER: '2' }, { HMS_LOAD_WORKFLOWS: 'doctor' },
    { HMS_LOAD_ENABLE_WRITES: 'true' }, { HMS_LOAD_INCLUDE_OPD_RUSH: 'true' },
  ]) assert.throws(() => harness(env), /medium-ci|Medium evidence/);
});

test('no fallback for missing or shared medium credentials', () => {
  for (const env of [
    { HMS_LOAD_ADMIN_ACCESS_TOKEN: '' }, { HMS_LOAD_BILLING_ACCESS_TOKEN: token('lab') },
    { HMS_LOAD_PROFILE: 'smoke', HMS_LOAD_EMAIL: marker, HMS_LOAD_PASSWORD: marker },
  ]) {
    const h = harness(env);
    assert.throws(h.setup, /distinct/);
    assert.deepEqual(h.requests, {});
  }
});

test('distinct tokens cannot mask duplicate, wrong-facility or overprivileged users', () => {
  for (const fields of [
    { id: uuid(1) }, { facility_id: uuid(45) }, { facility_code: 'other' },
    { password_change_required: true }, { permissions: permissions.reception },
    { permissions: [...permissions.doctor, 'admin.authority.manage'] },
  ]) {
    const h = harness({}, (_, role, user) => role === 'doctor'
      ? { body: JSON.stringify({ data: { ...user, ...fields } }) } : {});
    assert.throws(h.setup, /distinct authorized account/);
    assert.ok(!h.metrics.hms_role_accounts_verified);
  }
});

test('denials, redirects and malformed or placeholder dashboards do not produce latency evidence', () => {
  for (const response of [
    { status: 403 }, { status: 302 }, { status: 304 }, { status: 503 }, { body: marker },
    { body: JSON.stringify({ data: { ...snapshot, metrics: [] } }) },
    { body: JSON.stringify({ data: { ...snapshot, id: '00000000-0000-0000-0000-000000000000' } }) },
  ]) {
    const h = harness({}, (route) => route === '/api/v2/dashboards/snapshot' ? response : {});
    h.run('nurse', h.setup());
    assert.ok(!h.metrics.hms_dashboard_snapshot && !h.metrics.hms_dashboard_snapshot_samples);
    assert.ok(!h.metrics.hms_workflow_nurse);
    assert.equal(h.metrics.hms_errors, 1);
    assert.doesNotMatch(JSON.stringify(h.logs), /private-test-marker|ff000000/);
  }
});

test('missing role-scoped records and a failed secondary request invalidate the workflow', () => {
  for (const [role, failedRoute, data] of [
    ['doctor', '/api/v2/patients', []],
    ['doctor', '/api/v2/search/omni', { groups: { patients: [] } }],
    ['doctor', '/api/v2/patients/:id/chronicle', { patient: { id: uuid(10) }, notes: [{}] }],
    ['doctor', '/api/v2/patients/:patient_id/clinical/notes', []],
    ['nurse', '/api/v2/wards/board', []],
    ['billing', '/api/v2/nhis/claims', null],
  ]) {
    const h = harness({}, (route) => route === failedRoute ? { body: JSON.stringify({ data }) } : {});
    h.run(role, h.setup());
    assert.equal(h.metrics.hms_errors, 1);
    assert.ok(!h.metrics[`hms_workflow_${role}`]);
  }
});

test('transport exceptions count as failures without leaking the request URL', () => {
  const h = harness({}, (route) => {
    if (route === '/api/v2/patients/:id/chronicle') throw new Error(marker);
    return {};
  });
  h.run('doctor', h.setup());
  assert.equal(h.metrics.hms_errors, 1);
  assert.ok(!h.metrics.hms_workflow_doctor);
  assert.match(h.logs.join(' '), /status=0/);
  assert.doesNotMatch(JSON.stringify(h.logs), /private-test-marker|ff000000/);
});

test('only supported profile and scale labels can reach logs and tags', () => {
  assert.throws(() => harness({ HMS_LOAD_PROFILE: marker }), /Unsupported load/);
  assert.throws(() => harness({ HMS_LOAD_DATA_SCALE: marker }), /Unsupported load/);
});
