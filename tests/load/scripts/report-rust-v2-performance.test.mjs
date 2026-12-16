import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { protectedRoutes, verifiedMediumQueries } from './medium-query-evidence.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../..');
const REPORT_SCRIPT = path.join(SCRIPT_DIR, 'report-rust-v2-performance.mjs');
const RUNNER_SCRIPT = path.join(SCRIPT_DIR, 'run-rust-v2-regression.sh');

test('report passes when k6 and server metrics stay within baseline', () => {
  const fixture = createFixture();
  const result = runReport(fixture);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(readReport(fixture).status, 'pass');
});

test('report warns when p99 drifts above the baseline tolerance but below the fail tolerance', () => {
  const fixture = createFixture({ p99: 55 });
  const result = runReport(fixture);
  const report = readReport(fixture);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(report.status, 'warn');
  assert.match(report.warnings.join('\n'), /Auth\/me p99 55ms regressed/);
});

test('report fails when p99 materially regresses even below the absolute route budget', () => {
  const fixture = createFixture({ p99: 74 });
  const result = runReport(fixture);
  const report = readReport(fixture);

  assert.equal(result.status, 1);
  assert.equal(report.status, 'fail');
  assert.match(report.failures.join('\n'), /Auth\/me p99 74ms regressed/);
});

test('report is incomplete when metrics are missing in regression mode', () => {
  const fixture = createFixture();
  const result = runReport(fixture, { includeMetrics: false });
  const report = readReport(fixture);

  assert.equal(result.status, 2);
  assert.equal(report.status, 'incomplete');
  assert.match(report.incomplete.join('\n'), /Prometheus metrics were not provided/);
});

test('report fails when the auth freshness query reappears', () => {
  const fixture = createFixture({ authVersionQueries: 1 });
  const result = runReport(fixture);
  const report = readReport(fixture);

  assert.equal(result.status, 1);
  assert.equal(report.status, 'fail');
  assert.match(report.failures.join('\n'), /auth_invalidation_versions count 1 exceeded budget 0/);
});

test('report fails when route payload p99 exceeds the budget', () => {
  const fixture = createFixture({ payloadUpperBoundBytes: 262_144 });
  const result = runReport(fixture);
  const report = readReport(fixture);

  assert.equal(result.status, 1);
  assert.equal(report.status, 'fail');
  assert.match(report.failures.join('\n'), /Auth\/me payload p9[59] .* exceeded budget/);
});

test('report fails when DB pool wait p99 exceeds the budget', () => {
  const fixture = createFixture({ poolWaitUpperBoundSeconds: 0.05 });
  const result = runReport(fixture);
  const report = readReport(fixture);

  assert.equal(result.status, 1);
  assert.equal(report.status, 'fail');
  assert.match(report.failures.join('\n'), /Auth\/me DB pool wait p9[59] .* exceeded budget/);
});

test('report fails when route slow SQL exceeds the budget', () => {
  const fixture = createFixture({ slowQueries: 1 });
  const result = runReport(fixture);
  const report = readReport(fixture);

  assert.equal(result.status, 1);
  assert.equal(report.status, 'fail');
  assert.match(report.failures.join('\n'), /Auth\/me slow SQL\/query request ratio/);
});

test('runner still writes a report when k6 exits nonzero', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-perf-runner-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const fakeBin = path.join(dir, 'bin');
  const outDir = path.join(dir, 'out');
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(
    path.join(fakeBin, 'k6'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const summaryPath = args[args.indexOf('--summary-export') + 1];
fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
fs.writeFileSync(summaryPath, ${JSON.stringify(JSON.stringify(fullSummary()))});
process.exit(99);
`
  );
  fs.chmodSync(path.join(fakeBin, 'k6'), 0o755);

  const result = spawnSync('bash', [RUNNER_SCRIPT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      PATH: `${fakeBin}:${process.env.PATH}`,
      HMS_LOAD_OUT_DIR: outDir,
      HMS_LOAD_ALLOW_MISSING_METRICS: 'true',
    },
  });

  assert.equal(result.status, 99, result.stderr || result.stdout);
  assert.ok(fs.existsSync(path.join(outDir, 'summary.json')));
  assert.ok(fs.existsSync(path.join(outDir, 'report.json')));
});

function createFixture({
  p99 = 45,
  authVersionQueries = 0,
  payloadUpperBoundBytes = 4096,
  poolWaitUpperBoundSeconds = 0.001,
  slowQueries = 0,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-perf-report-'));
  const baselinePath = path.join(dir, 'baseline.json');
  const summaryPath = path.join(dir, 'summary.json');
  const metricsBeforePath = path.join(dir, 'metrics-before.prom');
  const metricsAfterPath = path.join(dir, 'metrics-after.prom');
  const reportPath = path.join(dir, 'report.json');

  fs.writeFileSync(
    baselinePath,
    `${JSON.stringify({
      schema_version: 1,
      name: 'test-baseline',
      budgets: {
        checks_failure_rate_max: 0,
        http_failure_rate_max: 0,
        hms_error_rate_max: 0,
        p99_regression_warn_ratio: 1.2,
        p99_regression_fail_ratio: 1.5,
        pool: {
          postgres_used_ratio_max: 0.9,
          auth_postgres_used_ratio_max: 0.9,
          min_idle_connections: 1,
        },
      },
      surfaces: [
        {
          id: 'auth_me',
          label: 'Auth/me',
          k6_metric: 'hms_auth_me',
          method: 'GET',
          route: '/api/v2/auth/me',
          status: '200',
          p99_ms_budget: 75,
          payload_p95_bytes_budget: 8192,
          payload_p99_bytes_budget: 16384,
          db_pool_wait_p95_ms_budget: 5,
          db_pool_wait_p99_ms_budget: 25,
          slow_queries_per_request_max: 0,
          observed_p99_ms: 45,
          db_queries_per_request_max: 0,
        },
      ],
      db_query_guards: [
        {
          id: 'auth_invalidation_versions',
          query: 'auth.user_auth_versions_for_facility',
          max_delta: 0,
          severity: 'fail',
        },
      ],
    })}\n`
  );

  fs.writeFileSync(
    summaryPath,
    `${JSON.stringify({
      metrics: {
        checks: { passes: 100, fails: 0, value: 1 },
        http_req_failed: { passes: 0, fails: 100, value: 0 },
        hms_errors: { passes: 0, fails: 100, value: 0 },
        hms_auth_me: { 'p(99)': p99 },
      },
    })}\n`
  );

  fs.writeFileSync(
    metricsBeforePath,
    prometheusText({
      authRequests: 0,
      authDbQueries: 0,
      authVersionQueries: 0,
    })
  );
  fs.writeFileSync(
    metricsAfterPath,
    prometheusText({
      authRequests: 100,
      authDbQueries: 0,
      authVersionQueries,
      payloadUpperBoundBytes,
      poolWaitUpperBoundSeconds,
      slowQueries,
    })
  );

  return { baselinePath, summaryPath, metricsBeforePath, metricsAfterPath, reportPath };
}

function runReport(fixture, { includeMetrics = true } = {}) {
  const args = [
    REPORT_SCRIPT,
    '--baseline',
    fixture.baselinePath,
    '--summary',
    fixture.summaryPath,
    '--json-out',
    fixture.reportPath,
  ];
  if (includeMetrics) {
    args.push('--metrics-before', fixture.metricsBeforePath, '--metrics-after', fixture.metricsAfterPath);
  }
  return spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8' });
}

function readReport(fixture) {
  return JSON.parse(fs.readFileSync(fixture.reportPath, 'utf8'));
}

function prometheusText({
  authRequests,
  authDbQueries,
  authVersionQueries,
  payloadUpperBoundBytes = 4096,
  poolWaitUpperBoundSeconds = 0.001,
  slowQueries = 0,
}) {
  return `hms_api_http_requests_total{method="GET",route="/api/v2/auth/me",status="200"} ${authRequests}
hms_api_http_db_query_count_sum{method="GET",route="/api/v2/auth/me",status="200"} ${authDbQueries}
hms_db_query_duration_seconds_count{query="auth.user_auth_versions_for_facility"} ${authVersionQueries}
${histogramText('hms_api_response_payload_bytes', payloadUpperBoundBytes, authRequests)}
${histogramText('hms_db_pool_wait_seconds', poolWaitUpperBoundSeconds, authRequests)}
hms_db_slow_query_total{route_pattern="/api/v2/auth/me",status_bucket="2xx",facility_safe="HMS"} ${slowQueries}
hms_api_postgres_pool_size 10
hms_api_postgres_pool_idle 10
hms_api_auth_postgres_pool_size 4
hms_api_auth_postgres_pool_idle 4
`;
}

function histogramText(metricName, upperBound, count) {
  const bounds = metricName === 'hms_api_response_payload_bytes'
    ? [1024, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576]
    : [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5];
  const lines = bounds.map((bound) => {
    const bucketCount = bound >= upperBound ? count : 0;
    return `${metricName}_bucket{route_pattern="/api/v2/auth/me",status_bucket="2xx",facility_safe="HMS",le="${bound}"} ${bucketCount}`;
  });
  lines.push(`${metricName}_bucket{route_pattern="/api/v2/auth/me",status_bucket="2xx",facility_safe="HMS",le="+Inf"} ${count}`);
  lines.push(`${metricName}_sum{route_pattern="/api/v2/auth/me",status_bucket="2xx",facility_safe="HMS"} ${upperBound * count}`);
  lines.push(`${metricName}_count{route_pattern="/api/v2/auth/me",status_bucket="2xx",facility_safe="HMS"} ${count}`);
  return lines.join('\n');
}

function fullSummary() {
  return {
    metrics: {
      checks: { passes: 100, fails: 0, value: 1 },
      http_req_failed: { passes: 0, fails: 100, value: 0 },
      hms_errors: { passes: 0, fails: 100, value: 0 },
      hms_auth_me: { 'p(99)': 44.969201250000054 },
      hms_patient_list: { 'p(99)': 87.51319561999989 },
      hms_patient_chronicle: { 'p(99)': 62.07690775000001 },
      hms_search: { 'p(99)': 91.10639380000033 },
      hms_ward_board: { 'p(99)': 44.874755079999765 },
      hms_dashboard_snapshot: { count: 100, 'p(95)': 30, 'p(99)': 50 },
      hms_laboratory: { 'p(99)': 52.631584040000064 },
      hms_inventory: { 'p(99)': 70.10218857999999 },
      hms_billing: { 'p(99)': 55.18153020000005 },
    },
  };
}

function mediumFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-perf-medium-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const files = {
    summary: path.join(dir, 'summary.json'),
    seed: path.join(dir, 'seed.json'),
    before: path.join(dir, 'before.prom'),
    after: path.join(dir, 'after.prom'),
    aggregate: path.join(dir, 'aggregate.json'),
  };
  const summary = fullSummary();
  summary.setup_data = { fixture: ['private-canary'] };
  const { metrics } = summary;
  metrics.hms_role_accounts_verified = { count: 7 };
  metrics.hms_dashboard_snapshot_samples = { count: 100 };
  metrics.iterations = { count: 700 };
  metrics.http_reqs = { count: 3798 };
  metrics.checks.passes = metrics.http_reqs.count;
  metrics.http_req_failed.fails = metrics.http_reqs.count;
  metrics.hms_errors.fails = metrics.http_reqs.count;
  for (const role of ['doctor', 'nurse', 'reception', 'lab', 'pharmacy', 'admin', 'billing']) {
    metrics[`hms_workflow_${role}`] = { count: 100 };
  }
  const samples = {
    hms_auth_me: 350, hms_patient_list: 300, hms_patient_chronicle: 100, hms_search: 100,
    hms_ward_board: 100, hms_dashboard_snapshot: 100, hms_laboratory: 400, hms_inventory: 400, hms_billing: 500,
  };
  const baseline = JSON.parse(fs.readFileSync(path.join(
    SCRIPT_DIR, '../baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json'
  )));
  let after = 'hms_api_postgres_pool_size 10\nhms_api_postgres_pool_idle 8\nhms_api_auth_postgres_pool_size 4\nhms_api_auth_postgres_pool_idle 4\n';
  for (const [key, count] of Object.entries(samples)) {
    metrics[key].count = count;
    metrics[key]['p(95)'] = 30;
  }
  let before = after;
  for (const { method, route, expected } of protectedRoutes(baseline.surfaces)) {
    const auth = route === '/api/v2/auth/me';
    const catalog = route === '/api/v2/laboratory/test-catalog';
    const queryCount = expected * (auth ? 1 : catalog ? 7 : 2);
    const labels = `method="${method}",route="${route}",status="200"`;
    const counters = (requests, queries) => [
      `hms_api_http_requests_total{${labels}} ${requests}`,
      `hms_api_http_db_query_count_sum{${labels}} ${queries}`,
      `hms_api_single_session_probe_requests_total{route_pattern="${route}",status_bucket="2xx",facility_safe="private-canary"} ${requests}`,
      histogramText('hms_api_response_payload_bytes', 4096, requests),
      histogramText('hms_db_pool_wait_seconds', 0.001, requests), '',
    ].join('\n').replaceAll('/api/v2/auth/me', route).replaceAll('facility_safe="HMS"', 'facility_safe="private-canary"');
    if (auth) before += counters(7, 7);
    after += counters(expected + (auth ? 7 : 0), queryCount + (auth ? 7 : 0));
  }
  after += 'hms_api_http_requests_total{method="GET",route="/api/v2/health/ready",status="200"} 1\n';
  const named = (query, count) => `hms_db_query_duration_seconds_count{query="${query}"} ${count}\n`;
  before += named('auth.user_auth_versions_for_facility', 11) + named('dashboard.refresh_projection', 1);
  after += named('auth.user_auth_versions_for_facility', 3808) + named('dashboard.refresh_projection', 1);
  for (const query of [
    'laboratory.orders.page', 'laboratory.results.page', 'laboratory.specimens.page',
    'laboratory.clinical_catalog.tests', 'laboratory.clinical.timeout',
    'care.lifecycle.identity', 'network.publication.lock',
    'care.lifecycle.authority', 'clinical.prescription.proof.deadline',
  ]) after += named(query, query === 'network.publication.lock' ? 400 : 100);
  return { dir, files, summary, metrics, before, after, seed: {
    scale: 'medium', patients: 2500, clinical_notes: 8000, ignored: 'private-canary',
  } };
}

function runMedium(fixture, { extra = [], before = true, medium = true, versioned = medium, mismatches = '0' } = {}) {
  const { files } = fixture;
  fs.writeFileSync(files.summary, JSON.stringify(fixture.summary));
  fs.writeFileSync(files.seed, JSON.stringify(fixture.seed));
  fs.writeFileSync(files.before, fixture.before);
  fs.writeFileSync(files.after, fixture.after);
  const args = [REPORT_SCRIPT, '--summary', files.summary, '--metrics-after', files.after];
  if (medium) args.push('--medium-profile', 'medium-ci', '--medium-seed-json', files.seed, '--aggregate-out', files.aggregate);
  if (versioned) {
    args.push('--query-contract', 'medium-ci-v2');
    if (!extra.includes('--k6-exit')) args.push('--k6-exit', '0');
    if (mismatches !== null) args.push('--request-query-mismatches', mismatches);
  }
  if (before) args.push('--metrics-before', files.before);
  const result = spawnSync(process.execPath, [...args, ...extra], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.doesNotMatch(result.stdout + result.stderr, /private-canary/);
  if (fs.existsSync(files.aggregate)) {
    const serialized = fs.readFileSync(files.aggregate, 'utf8');
    assert.doesNotMatch(serialized, /private-canary|setup_data|hms-perf-medium-|\.prom|summary\.json/);
    result.aggregate = JSON.parse(serialized);
  }
  return result;
}

test('medium-ci aggregates measured role coverage and dashboard p95/p99 without private inputs', (t) => {
  const { status, aggregate, stderr, stdout } = runMedium(mediumFixture(t));
  assert.equal(status, 0, stderr || stdout);
  assert.equal(aggregate.status, 'pass');
  assert.equal(aggregate.query_contract, 'medium-ci-v2');
  assert.match(stdout, /Active query contract: medium-ci-v2/);
  assert.match(stdout, /Historical query budgets: fail/);
  const baseline = JSON.parse(fs.readFileSync(path.join(
    SCRIPT_DIR, '../baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json'
  )));
  assert.equal(verifiedMediumQueries(aggregate, baseline), true);
  assert.equal(aggregate.historical_queries.status, 'fail');
  assert.deepEqual(aggregate.historical_queries.failures, [
    'Auth/me DB queries/request 1 exceeded budget 0',
    'Laboratory routes DB queries/request 3.25 exceeded budget 2',
    'auth_invalidation_versions count 3,797 exceeded budget 0',
  ]);
  assert.deepEqual(aggregate.failures, []);
  assert.deepEqual(aggregate.incomplete, []);
  assert.equal(aggregate.medium_queries.request_query_mismatches, 0);
  assert.equal(aggregate.medium_queries.protected_requests, 3797);
  assert.equal(aggregate.medium_queries.single_session_probe_requests, 3797);
  assert.equal(aggregate.medium_queries.version_queries, 3797);
  assert.equal(aggregate.medium_queries.auth_me_queries, 357);
  assert.equal(aggregate.medium_queries.auth_me_checkouts, 357);
  assert.equal(aggregate.medium_queries.projection_refreshes, 0);
  assert.equal(aggregate.medium_queries.laboratory_operations['network.publication.lock'], 400);
  assert.equal(aggregate.medium_queries.laboratory_queries['test-catalog'], 700);
  assert.equal(aggregate.environment.profile, 'medium-ci');
  assert.deepEqual(aggregate.data_scale, { label: 'medium', patients: 2500, clinical_notes: 8000 });
  assert.equal(aggregate.role_accounts_verified, 7);
  assert.deepEqual(Object.values(aggregate.workflows), Array(7).fill(100));
  const dashboard = aggregate.surfaces.find((row) => row.k6_metric === 'hms_dashboard_snapshot');
  assert.equal(dashboard.observed_p95_ms, 30);
  assert.equal(dashboard.observed_p99_ms, 50);
  assert.equal(dashboard.observed_samples, 100);
  assert.equal(dashboard.observed_server_requests, 100);
  assert.equal(dashboard.p99_ms_budget, 250);
  assert.equal(aggregate.historical_queries.surfaces.find(row => row.id === 'auth_me').db_queries_per_request_max, 0);
  assert.equal(aggregate.historical_queries.guards.find(row => row.id === 'auth_invalidation_versions').budget, 0);
  assert.equal(aggregate.surfaces.find(row => row.id === 'auth_me').db_queries_per_request_max, 1);
  assert.equal(aggregate.surfaces.find(row => row.id === 'laboratory').db_queries_per_request_max, 3.25);
});

test('a new run cannot inherit the historical missing-dashboard waiver', (t) => {
  const fixture = mediumFixture(t);
  delete fixture.metrics.hms_dashboard_snapshot;
  const result = runMedium(fixture, { medium: false });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /missing or invalid k6 metric hms_dashboard_snapshot/);
});

for (const [label, change, expected, exit = 2] of [
  ['wrong seed size', (f) => { f.seed.patients = 2499; }, /medium seed/],
  ['unverified notes', (f) => { delete f.seed.clinical_notes; }, /medium seed/],
  ['wrong seed label', (f) => { f.seed.scale = 'large'; }, /medium seed/],
  ['fewer accounts', (f) => { f.metrics.hms_role_accounts_verified.count = 6; }, /distinct verified/],
  ['missing role', (f) => { delete f.metrics.hms_workflow_reception; }, /reception workflow/],
  ['partial role', (f) => { f.metrics.hms_workflow_admin.count = 99; }, /admin workflow/],
  ['truncated load', (f) => { f.metrics.iterations.count--; }, /700 iterations/],
  ['skipped request', (f) => { f.metrics.http_reqs.count--; }, /3,798 HTTP requests/],
  ['missing dashboard p95', (f) => { delete f.metrics.hms_dashboard_snapshot['p(95)']; }, /Dashboard snapshot/],
  ['empty trend', (f) => { f.metrics.hms_dashboard_snapshot.count = 0; }, /Dashboard snapshot/],
  ['mismatched sampled reads', (f) => { f.metrics.hms_dashboard_snapshot_samples.count--; }, /successful dashboard reads/],
  ['missing group samples', (f) => { f.metrics.hms_billing.count = 400; }, /Billing routes/],
  ['missing failure samples', (f) => { f.metrics.http_req_failed = { value: 0 }; }, /http_req_failed samples/],
  ['empty before scrape', (f) => { f.before = ''; }, /before snapshot/, 1],
  ['missing query evidence', (f) => { f.after = f.after.replace(/^hms_api_http_db_query_count_sum.*$/gm, ''); }, /missing DB query counter/],
  ['wrong server count', (f) => { f.after = f.after.replace('status="200"} 364', 'status="200"} 365'); }, /Auth\/me requires matching traffic/, 1],
  ['absent pool evidence', (f) => { f.after = f.after.replace(/^hms_db_pool_wait_seconds.*$/gm, ''); }, /DB pool wait samples/],
  ['missing dashboard checkout samples', (f) => {
    f.after = f.after.replace(/^hms_db_pool_wait_seconds.*dashboards\/snapshot.*$/gm, '');
  }, /DB pool wait samples/],
]) {
  test(`medium-ci rejects ${label}`, (t) => {
    const fixture = mediumFixture(t);
    change(fixture);
    const result = runMedium(fixture);
    assert.equal(result.status, exit, result.stdout || result.stderr);
    assert.equal(result.aggregate.status, exit === 1 ? 'fail' : 'incomplete');
    assert.match(result.aggregate.incomplete.join('\n'), expected);
  });
}

test('medium-ci requires counter deltas and cannot use the smoke exception', (t) => {
  const snapshot = runMedium(mediumFixture(t), { before: false });
  assert.equal(snapshot.status, 1);
  assert.match(snapshot.aggregate.incomplete.join('\n'), /before and after metrics/);
  const bypass = runMedium(mediumFixture(t), { extra: ['--allow-missing-metrics'] });
  assert.equal(bypass.status, 2);
  assert.equal(bypass.aggregate, undefined);
});

test('medium-ci rejects a dashboard p95 breach even within the p99 budget', (t) => {
  const fixture = mediumFixture(t);
  Object.assign(fixture.metrics.hms_dashboard_snapshot, { 'p(95)': 151, 'p(99)': 200 });
  const result = runMedium(fixture);
  assert.equal(result.status, 1);
  assert.match(result.aggregate.failures.join('\n'), /Dashboard snapshot p95 exceeded budget 150ms/);
});

test('medium-ci retains a k6 threshold failure from the export even when the exit code is unavailable', (t) => {
  const fixture = mediumFixture(t);
  fixture.metrics.hms_dashboard_snapshot.thresholds = { 'private-canary': true };
  const result = runMedium(fixture);
  assert.equal(result.status, 1);
  assert.match(result.aggregate.failures.join('\n'), /k6 threshold failed/);
});

test('failed k6 evidence is diagnostic only and cannot become a baseline', (t) => {
  const fixture = mediumFixture(t);
  const result = runMedium(fixture, { extra: ['--k6-exit', '99'] });
  assert.equal(result.status, 1);
  assert.equal(result.aggregate.status, 'fail');
  const reuse = runMedium(mediumFixture(t), { medium: false, extra: ['--baseline', fixture.files.aggregate] });
  assert.equal(reuse.status, 2);
});

test('medium runner fails before k6 when no measured seed is supplied', (t) => {
  const fixture = mediumFixture(t);
  const result = spawnSync('bash', [RUNNER_SCRIPT], {
    cwd: REPO_ROOT, encoding: 'utf8',
    env: { PATH: process.env.PATH, HMS_LOAD_OUT_DIR: fixture.dir, HMS_LOAD_DATA_SCALE: 'medium', HMS_LOAD_PROFILE: 'medium-ci' },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /HMS_LOAD_MEDIUM_SEED_JSON/);
  assert.deepEqual(fs.readdirSync(fixture.dir), []);
});

test('manual medium wrapper forwards the measured seed, both snapshots and k6 verdict once', (t) => {
  const fixture = mediumFixture(t);
  const { dir, files } = fixture;
  fs.writeFileSync(files.seed, JSON.stringify(fixture.seed));
  fs.writeFileSync(files.before, fixture.before);
  fs.writeFileSync(files.after, fixture.after);
  fs.writeFileSync(files.summary, JSON.stringify(fixture.summary));
  fs.writeFileSync(path.join(dir, 'k6'), `#!/bin/sh
set -eu
while [ "$1" != --summary-export ]; do shift; done
cp "$STUB_DIR/summary.json" "$2"
exit "$STUB_EXIT"
`, { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'curl'), `#!/bin/sh
set -eu
while [ "$1" != -o ]; do shift; done
case "$2" in
  *-before.prom) cp "$STUB_DIR/before.prom" "$2" ;;
  *-after.prom) cp "$STUB_DIR/after.prom" "$2" ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const run = (exit) => spawnSync('bash', [RUNNER_SCRIPT], {
    cwd: REPO_ROOT, encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`, STUB_DIR: dir, STUB_EXIT: String(exit),
      HMS_LOAD_PROFILE: 'medium-ci', HMS_LOAD_DATA_SCALE: 'medium',
      HMS_LOAD_OUT_DIR: path.join(dir, 'run'), HMS_LOAD_MEDIUM_SEED_JSON: files.seed,
      HMS_LOAD_METRICS_URL: 'http://invalid.test',
    },
  });
  const result = run(99);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  const evidence = JSON.parse(fs.readFileSync(path.join(dir, 'run/aggregate.json')));
  assert.equal(evidence.status, 'fail');
  assert.equal(evidence.query_contract, undefined);
  assert.deepEqual(evidence.failures, [
    'k6 exited unsuccessfully.',
    'Auth/me DB queries/request 1 exceeded budget 0',
    'Laboratory routes DB queries/request 3.25 exceeded budget 2',
    'auth_invalidation_versions count 3,797 exceeded budget 0',
  ]);
  assert.deepEqual(evidence.incomplete, []);
  assert.equal(run(0).status, 2, 'stale output directory must not be reused');
});

test('explicit fixed v2 selection preserves the May verdict and cannot replace its baseline', t => {
  const fixture = mediumFixture(t);
  const current = runMedium(fixture);
  const original = runMedium(mediumFixture(t), { versioned: false });
  assert.equal(current.status, 0);
  assert.equal(original.status, 1);
  assert.equal(original.aggregate.query_contract, undefined);
  assert.deepEqual(original.aggregate.failures, current.aggregate.historical_queries.failures);
  const reuse = runMedium(mediumFixture(t), { medium: false, extra: ['--baseline', fixture.files.aggregate] });
  assert.equal(reuse.status, 2);
  for (const extra of [['--query-contract', 'other'], ['--medium-profile', 'stress'], ['--k6-exit', '99', '--k6Exit', '0']]) {
    assert.equal(runMedium(mediumFixture(t), { extra }).status, 2);
  }
});

const probe = 'hms_db_query_duration_seconds_count{query="auth.user_auth_versions_for_facility"}';
for (const [label, change, expected] of [
  ['additional unmeasured status', f => {
    f.after += 'hms_api_http_requests_total{method="GET",route="/api/v2/laboratory/test-catalog",status="204"} 1\n';
  }, /Unexpected method or status/],
  ['dashboard p99 boundary', f => { f.metrics.hms_dashboard_snapshot['p(99)'] = 250; }, /must be below/],
  ['missing warm proof', f => { f.before = f.before.replace(probe + ' 11', ''); }, /Durable version queries/],
  ['absent proof', f => { f.after = f.after.replace(probe + ' 3808', ''); }, /Durable version queries/],
  ['counter reset', f => { f.after = f.after.replace(probe + ' 3808', probe + ' 10'); }, /Durable version queries/],
  ['duplicate version counter', f => { f.after += probe + ' 0\n'; }, /Durable version queries/],
  ['extra version label', f => { f.after = f.after.replace(probe, probe.replace('}', ',note="private-canary"}')); }, /Durable version queries/],
  ['fractional evidence', f => { f.after = f.after.replace(' 3808\n', ' 3807.5\n'); }, /Durable version queries/],
  ['nonfinite evidence', f => { f.after = f.after.replace(' 3808\n', ' NaN\n'); }, /Durable version queries/],
  ['under-counted probe', f => { f.after = f.after.replace(' 3808\n', ' 3807\n'); }, /Durable version queries recorded 3796/],
  ['excess probe', f => { f.after = f.after.replace(' 3808\n', ' 3809\n'); }, /Durable version queries recorded 3798/],
  ['offsetting skipped and repeated probes', f => {
    f.after = f.after.replace(/(hms_api_single_session_probe_requests_total.*nursing\/tasks.*) 100\n/, '$1 98\n');
  }, /nursing\/tasks requests with exactly one session probe/],
  ['mixed facilities', f => {
    f.after = f.after.replace(/(hms_api_single_session_probe_requests_total.*nursing\/tasks.*)private-canary/, '$1other');
  }, /nursing\/tasks requests with exactly one session probe/],
  ['missing checkout', f => {
    f.after = f.after.replace(/(hms_db_pool_wait_seconds_count.*auth\/me.*) 364\n/, '$1 363\n');
  }, /Auth\/me checkouts/],
  ['offsetting lab overrun and omission', f => {
    f.after = f.after.replace(/(hms_api_http_db_query_count_sum.*test-catalog.*) 700\n/, '$1 699\n')
      .replace(/(hms_api_http_db_query_count_sum.*laboratory\/orders.*) 200\n/, '$1 201\n');
  }, /laboratory\/orders query events/],
  ['missing catalog proof', f => {
    f.after = f.after.replace('care.lifecycle.identity"} 100', 'care.lifecycle.identity"} 99');
  }, /care.lifecycle.identity recorded 99/],
  ['dashboard refresh', f => {
    f.after = f.after.replace('dashboard.refresh_projection"} 1', 'dashboard.refresh_projection"} 2');
  }, /Dashboard projection refreshes/],
  ['ordinary budget regression', f => {
    f.after = f.after.replace(/(hms_api_http_db_query_count_sum.*wards\/board.*) 200\n/, '$1 201\n');
  }, /Ward board DB queries/],
]) {
  test(`medium-ci-v2 rejects ${label}`, t => {
    const fixture = mediumFixture(t);
    change(fixture);
    const { status, aggregate } = runMedium(fixture);
    assert.ok(status === 1 || status === 2);
    assert.match([...aggregate.failures, ...aggregate.incomplete].join('\n'), expected);
  });
}

test('the May query guard accepts label whitespace and rejects malformed counters', () => {
  for (const [separator, status] of [[' ', 1], [',,', 2]]) {
    const fixture = createFixture({ authVersionQueries: 1 });
    const after = fs.readFileSync(fixture.metricsAfterPath, 'utf8');
    const changed = after.replace(probe, probe.replace('}', separator + '}'));
    fs.writeFileSync(fixture.metricsAfterPath, changed);
    assert.equal(runReport(fixture).status, status);
  }
});

test('v2 requires independent request checks even when the aggregate counts match', t => {
  for (const mismatches of [null, 'private-canary', '2']) {
    const { status, aggregate } = runMedium(mediumFixture(t), { mismatches });
    assert.equal(status, mismatches === '2' ? 1 : 2);
    assert.match([...aggregate.failures, ...aggregate.incomplete].join('\n'), /Per-response query mismatches/);
    assert.equal(aggregate.medium_queries.request_query_mismatches, mismatches === '2' ? 2 : null);
  }
});

for (const [query, expected] of [
  ['network.publication.lock', 400], ['care.lifecycle.identity', 100],
  ['care.lifecycle.authority', 100], ['clinical.prescription.proof.deadline', 100],
]) {
  test(`v2 rejects both missing and extra ${query} events`, t => {
    for (const observed of [expected - 1, expected + 1]) {
      const fixture = mediumFixture(t);
      const series = `hms_db_query_duration_seconds_count{query="${query}"}`;
      fixture.after = fixture.after.replace(`${series} ${expected}`, `${series} ${observed}`);
      const { status, aggregate } = runMedium(fixture);
      assert.equal(status, 1);
      assert.deepEqual(aggregate.failures, [`${query} recorded ${observed}, expected ${expected}.`]);
      assert.equal(aggregate.historical_queries.failures.length, 3);
    }
  });
}
