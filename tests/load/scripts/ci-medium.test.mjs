import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mediumQueryBudgets } from './medium-query-evidence.mjs';

const referenceFile = 'rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json';
const reference = new URL(`../baselines/${referenceFile}`, import.meta.url);
const baseline = JSON.parse(fs.readFileSync(reference));
const current = mediumQueryBudgets(baseline);
const requests = { auth_me: 357, patient_list: 300, laboratory: 400, inventory: 400, billing: 500 };

const dashboard = {
  k6_metric: 'hms_dashboard_snapshot', observed_samples: 100, observed_server_requests: 100,
  observed_p95_ms: 8, observed_p99_ms: 12,
};
const passing = {
  schema_version: 1, name: 'rust-v2-medium-ci', status: 'pass',
  query_contract: 'medium-ci-v2',
  compared_to: baseline.name,
  historical_queries: {
    status: 'fail', failures: [
      'Auth/me DB queries/request 1 exceeded budget 0',
      'Laboratory routes DB queries/request 3.25 exceeded budget 2',
      'auth_invalidation_versions count 3,797 exceeded budget 0',
    ], warnings: [], incomplete: [],
    surfaces: baseline.surfaces.map(({ id, db_queries_per_request_max }) => ({
      id, db_queries_per_request_max, status: ['auth_me', 'laboratory'].includes(id) ? 'fail' : 'pass',
    })),
    guards: baseline.db_query_guards.map(({ id, max_delta, max_per_route_request }) => ({
      id, budget: max_delta ?? max_per_route_request, status: id === 'auth_invalidation_versions' ? 'fail' : 'pass',
    })),
  },
  db_query_guards: current.db_query_guards,
  observed_query_guards: current.db_query_guards.map(({ id }) => ({
    id, count: id === 'auth_invalidation_versions' ? 3797 : 0,
    value: id === 'auth_invalidation_versions' ? 3797 : 0, status: 'pass',
  })),
  medium_queries: {
    request_query_mismatches: 0, protected_requests: 3797, single_session_probe_requests: 3797, version_queries: 3797,
    auth_me_queries: 357, auth_me_checkouts: 357, projection_refreshes: 0,
    claimed_projection_refreshes: 0, queued_refreshes: 0,
    laboratory_queries_per_request: { orders: 2, specimens: 2, results: 2, 'test-catalog': 7 },
    laboratory_queries: { orders: 200, specimens: 200, results: 200, 'test-catalog': 700 },
    laboratory_operations: Object.fromEntries([
      'laboratory.orders.page', 'laboratory.results.page', 'laboratory.specimens.page',
      'laboratory.clinical_catalog.tests', 'laboratory.clinical.timeout',
      'care.lifecycle.identity', 'network.publication.lock', 'care.lifecycle.authority',
      'clinical.prescription.proof.deadline',
    ].map(query => [query, query === 'network.publication.lock' ? 400 : 100])),
  },
  environment: { profile: 'medium-ci', kind: 'synthetic', writes: 'disabled' },
  data_scale: { label: 'medium', patients: 2500, clinical_notes: 8000 },
  role_accounts_verified: 7, http_requests: 3798, dashboard_successful_reads: 100,
  observed_summary: { checks_passed: 3798, checks_failed: 0, http_failure_rate: 0, hms_error_rate: 0 },
  workflows: { nurse: 100, doctor: 100, reception: 100, lab: 100, pharmacy: 100, billing: 100, admin: 100 },
  surfaces: current.surfaces.map(({ id, db_queries_per_request_max }) => ({
    id, db_queries_per_request_max, observed_server_requests: requests[id] ?? 100,
    observed_server_db_queries: id === 'laboratory' ? 1300 : requests[id] ?? 100,
    ...id === 'dashboard_snapshot' ? dashboard : {},
  })), failures: [], warnings: [], incomplete: [],
};

// Exercise the real entrypoint outside the checkout, with an isolated test
// suite and a stand-in for the guarded runner. Never launch Cargo or k6.
function run(t, { result = passing, exit = 0, extraEnv = {}, failUnit = false, args = [], link = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'medium ci '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'tests/load/scripts');
  const cli = path.join(scripts, 'ci-medium.sh');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(scripts, '../baselines'));
  fs.copyFileSync(reference, path.join(scripts, '../baselines', referenceFile));
  fs.copyFileSync(new URL('./ci-medium.sh', import.meta.url), cli);
  fs.copyFileSync(new URL('./medium-query-evidence.mjs', import.meta.url), path.join(scripts, 'medium-query-evidence.mjs'));
  fs.writeFileSync(path.join(scripts, 'gate.test.mjs'),
    failUnit ? 'process.exit(1)' : "import fs from 'node:fs'; fs.writeFileSync('unit-ok', '');");
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'k6'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'git'), `#!/bin/sh
[ "$*" = "config --local --get hms.cargoTarget" ] || exit 99
printf '%s\\n' "$EXPECTED_TARGET"
`, { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'scripts/test-rust.py'), `
import os, sys
from pathlib import Path
Path('runner-started').touch()
assert Path('unit-ok').is_file()
assert sys.argv[1:] == ['--target-dir', os.environ['EXPECTED_TARGET'], *${JSON.stringify(args)},
    '--', '-p', 'hms-api', '--test', 'phase4_medium', '--', '--include-ignored', '--test-threads=1']
assert os.environ['HMS_PERF_SEED_SCALE'] == 'medium'
assert not any(key.startswith(('K6_', 'HMS_LOAD_')) and key != 'HMS_LOAD_MEDIUM_DIR' for key in os.environ)
private = Path(os.environ['HMS_LOAD_MEDIUM_DIR'])
assert private.is_dir() and private.stat().st_mode & 0o777 == 0o700 and not list(private.iterdir())
(private / 'summary.json').write_text('private-canary')
if Path('new').exists():
    target = private / 'aggregate.json'
    ${link ? "target.symlink_to(Path('aggregate.json').absolute())" : "target.write_bytes(Path('new').read_bytes())"}
sys.exit(${exit})
`);
  const prior = JSON.stringify(passing);
  fs.writeFileSync(path.join(root, 'aggregate.json'), prior);
  if (result !== null) fs.writeFileSync(path.join(root, 'new'), JSON.stringify(result));
  const target = path.join(root, 'existing target');
  const child = spawnSync('bash', [cli, ...args], {
    cwd: scripts, encoding: 'utf8',
    env: {
      PATH: `${root}:${process.env.PATH}`, TMPDIR: root, EXPECTED_TARGET: target,
      HMS_CARGO_TARGET: target, HMS_LOAD_PROFILE: 'stress', HMS_LOAD_MEDIUM_DIR: root,
      HMS_LOAD_BASE_URL: 'private-canary', HMS_LOAD_METRICS_URL: 'private-canary',
      HMS_LOAD_ADMIN_ACCESS_TOKEN: 'private-canary', K6_OUT: 'private-canary',
      ...extraEnv,
    },
  });
  assert.doesNotMatch(child.stdout + child.stderr, /private-canary/);
  assert.equal(fs.readFileSync(path.join(root, 'aggregate.json'), 'utf8'), prior);
  const runs = fs.readdirSync(root).filter(name => name.startsWith('hms-medium-ci.'));
  assert.ok(runs.length <= 1);
  const files = runs.flatMap(dir => fs.readdirSync(path.join(root, dir)));
  if (!files.length) assert.deepEqual(runs, [], 'failed runs must clean private directories');
  const started = fs.existsSync(path.join(root, 'runner-started'));
  return { child, started, files, dir: runs.length === 1 ? path.join(root, runs[0]) : null };
}

test('medium CI runs unit and guarded integration checks and retains only the fresh aggregate', t => {
  for (const options of [{}, { args: ['--min-free-gib', '70'], extraEnv: { HMS_CARGO_TARGET: '' } }]) {
    const { child, dir, files } = run(t, options);
    assert.equal(child.status, 0, child.stderr || child.stdout);
    assert.deepEqual(files, ['aggregate.json']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'aggregate.json'))), passing);
    assert.match(child.stdout, /^aggregate=/m);
  }
});

test('medium CI refuses zero selected tests, stale links and incomplete pass evidence', t => {
  for (const options of [
    { result: null }, { link: true }, { result: { ...passing, role_accounts_verified: 6 } },
    { result: { ...passing, surfaces: [] } }, { result: { ...passing, http_requests: 3797 } },
    { result: { ...passing, observed_summary: { ...passing.observed_summary, checks_failed: 1 } } },
    { result: { ...passing, surfaces: [{ ...dashboard, observed_server_requests: 99 }] } },
    { result: { ...passing, surfaces: [{ ...dashboard, observed_p95_ms: 13 }] } },
    { result: { ...passing, workflows: { ...passing.workflows, lab: 99 } } },
    { result: { ...passing, data_scale: { ...passing.data_scale, patients: 2499 } } },
    { result: { ...passing, failures: ['failed query budget'] } },
    { result: { ...passing, query_contract: undefined } },
    { result: { ...passing, historical_queries: undefined } },
    { result: { ...passing, historical_queries: { ...passing.historical_queries, guards: [] } } },
    { result: { ...passing, historical_queries: { ...passing.historical_queries, failures: 'abc' } } },
    { result: { ...passing, observed_query_guards: [] } },
    { result: { ...passing, observed_query_guards: passing.observed_query_guards.map(g => ({ ...g, value: 0 })) } },
    { result: { ...passing, surfaces: passing.surfaces.map(s => s.id === 'laboratory'
      ? { ...s, observed_server_db_queries: 1299 } : s) } },
    { result: { ...passing, medium_queries: undefined } },
    { result: { ...passing, medium_queries: { ...passing.medium_queries, request_query_mismatches: 1 } } },
    { result: { ...passing, medium_queries: { ...passing.medium_queries, single_session_probe_requests: 3796 } } },
    { result: { ...passing, medium_queries: { ...passing.medium_queries, version_queries: 3798 } } },
    { result: { ...passing, medium_queries: { ...passing.medium_queries, laboratory_operations: {} } } },
    ...[399, 401].map(count => ({ result: { ...passing, medium_queries: {
      ...passing.medium_queries,
      laboratory_operations: { ...passing.medium_queries.laboratory_operations, 'network.publication.lock': count },
    } } })),
  ]) {
    const { child, files } = run(t, options);
    assert.equal(child.status, 1);
    assert.match(child.stderr, /No baseline accepted/);
    assert.deepEqual(files, []);
  }
});

test('medium CI keeps non-passing verdicts separate and propagates a nonzero test status', t => {
  for (const [status, exit] of [['warn', 0], ['incomplete', 2], ['fail', 101]]) {
    const result = { ...passing, status };
    const { child, files, dir } = run(t, { result, exit });
    assert.equal(child.status, exit || 1);
    assert.doesNotMatch(child.stdout, /^aggregate=/m);
    assert.match(child.stderr, /^diagnostic=/m);
    assert.deepEqual(files, ['diagnostic.json']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'diagnostic.json'))), result);
  }
  for (const result of [null, passing]) {
    const { child, files } = run(t, { result, exit: 42 });
    assert.equal(child.status, 42);
    assert.deepEqual(files, []);
  }
});

test('medium CI stops before the guarded runner on failed prerequisites or unit tests', t => {
  for (const options of [
    { extraEnv: { HMS_TEST_DATABASE_URL: 'private-canary' } },
    { extraEnv: { HMS_ENV: ' Production ' } }, { args: ['--min-free-gib', '--help'] },
    { args: ['--', '--no-run'] }, { failUnit: true },
  ]) {
    const { child, started, files } = run(t, options);
    assert.equal(child.status, options.failUnit ? 1 : 2);
    assert.equal(started, false);
    assert.deepEqual(files, []);
  }
});
