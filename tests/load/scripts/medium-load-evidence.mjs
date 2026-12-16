// See docs/performance/performance-budget.md and the fixed per-VU medium-ci scenario.
const ROLES = ['reception', 'doctor', 'nurse', 'lab', 'pharmacy', 'billing', 'admin'];
const PROFILES = ['medium-ci', 'smoke', 'baseline', 'small-site', 'busy-site', 'stress', 'soak'];
const CI_SAMPLES = {
  auth_me: 350,
  patient_list: 300,
  patient_chronicle: 100,
  omni_search: 100,
  ward_board: 100,
  dashboard_snapshot: 100,
  laboratory: 400,
  inventory: 400,
  billing: 500,
};
const P95_MS = { dashboard_snapshot: 150, patient_chronicle: 200, ward_board: 150 };

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function verifyMediumRun({ profile, seed, metrics, latency, server, poolWait, failures, incompletes }) {
  const fixed = profile === 'medium-ci';
  const knownProfile = PROFILES.includes(profile);
  if (!knownProfile) incompletes.push('Unrecognized medium run profile.');
  if (seed?.scale !== 'medium' || seed.patients !== 2500 || seed.clinical_notes !== 8000) {
    incompletes.push('Expected the measured medium seed of 2,500 patients and 8,000 clinical notes.');
  }
  if (server.mode !== 'counter_delta') incompletes.push('Medium runs require before and after metrics.');
  if (fixed && metrics.iterations?.count !== 700) {
    incompletes.push('medium-ci must complete exactly 700 iterations.');
  }
  const requests = count(metrics.http_reqs?.count);
  // 33 workflow reads per round, 350 session checks, 140 notification reads,
  // seven account verifications and one readiness probe.
  if (fixed && requests !== 3798) {
    incompletes.push('medium-ci must issue exactly 3,798 HTTP requests.');
  }
  for (const key of ['checks', 'http_req_failed', 'hms_errors']) {
    const metric = metrics[key];
    const passes = count(metric?.passes);
    const fails = count(metric?.fails);
    if (passes === null || fails === null || passes + fails === 0 || metric.value !== passes / (passes + fails)
        || (fixed && passes + fails !== requests)) {
      incompletes.push(`Missing or inconsistent ${key} samples.`);
    }
  }
  // k6 --summary-export serializes each threshold as a boolean failure flag.
  if (Object.values(metrics).some((metric) => Object.values(metric?.thresholds || {}).includes(true))) {
    failures.push('A k6 threshold failed.');
  }
  const accounts = count(metrics.hms_role_accounts_verified?.count);
  if (accounts !== ROLES.length) incompletes.push('Expected seven distinct verified role accounts.');
  const workflows = {};
  for (const role of ROLES) {
    workflows[role] = count(metrics[`hms_workflow_${role}`]?.count);
    if (fixed ? workflows[role] !== 100 : !workflows[role]) {
      incompletes.push(`Insufficient or unexpected successful ${role} workflow count.`);
    }
  }
  for (const row of latency) {
    const serverCount = server.surfaces.find((surface) => surface.id === row.id)?.requests;
    // The seven setup /auth/me probes run before iterations and outside the trend.
    const expectedRequests = CI_SAMPLES[row.id] + (row.id === 'auth_me' ? ROLES.length : 0);
    if (!count(row.samples) || !(row.p95_ms > 0 && row.p95_ms <= row.p99_ms)
        || (fixed && (row.samples !== CI_SAMPLES[row.id] || serverCount !== expectedRequests))
        || !(serverCount >= row.samples)) {
      incompletes.push(`${row.label} requires matching traffic, trend samples and ordered p95/p99.`);
    }
    if (row.id === 'dashboard_snapshot' && metrics.hms_dashboard_snapshot_samples?.count !== row.samples) {
      incompletes.push('Dashboard snapshot trend must match successful dashboard reads.');
    }
    if (fixed && row.p99_ms === row.budget_ms) {
      failures.push(`${row.label} p99 must be below ${row.budget_ms}ms.`);
      row.status = 'fail';
    }
    if (row.p95_ms > P95_MS[row.id]) {
      failures.push(`${row.label} p95 exceeded budget ${P95_MS[row.id]}ms.`);
      row.status = 'fail';
    }
  }
  if (poolWait.available && poolWait.rows.some((row) => !count(row.samples))) {
    incompletes.push('Missing DB pool wait samples for one or more medium routes.');
  }
  return {
    environment: { kind: 'synthetic', profile: knownProfile ? profile : null, writes: 'disabled' },
    data_scale: {
      label: seed?.scale === 'medium' ? 'medium' : null,
      patients: count(seed?.patients),
      clinical_notes: count(seed?.clinical_notes),
    },
    role_accounts_verified: accounts,
    workflows,
    http_requests: requests,
    dashboard_successful_reads: count(metrics.hms_dashboard_snapshot_samples?.count),
  };
}

// Only the checked-in baseline and the selected fixed query contract supply budgets.
// Never spread the raw k6 export, seed proof, local paths or Prometheus labels.
export function mediumAggregate(baseline, report) {
  const { checks, failures, latency } = report.k6;
  return {
    schema_version: 1,
    name: report.coverage.environment.profile === 'medium-ci'
      ? 'rust-v2-medium-ci' : `rust-v2-medium-${report.coverage.environment.profile}`,
    status: report.status,
    captured_at: new Date().toISOString(),
    compared_to: baseline.name,
    ...report.coverage,
    budgets: baseline.budgets,
    observed_summary: {
      checks_passed: checks.passes,
      checks_failed: checks.failed,
      http_failure_rate: failures.http_req_failed.rate,
      hms_error_rate: failures.hms_errors.rate,
    },
    surfaces: baseline.surfaces.map((surface, index) => {
      const { notes, missing_k6_metric, ...reference } = surface;
      const row = latency[index];
      const match = (result) => result.id === surface.id;
      const server = report.server.surfaces.find(match);
      const payload = report.payload.rows.find(match);
      const poolWait = report.pool_wait.rows.find(match);
      return {
        ...reference,
        p95_ms_budget: P95_MS[row.id],
        observed_samples: row.samples,
        observed_p95_ms: row.p95_ms,
        observed_p99_ms: row.p99_ms,
        observed_server_requests: server?.requests ?? null,
        observed_server_db_queries: server?.db_queries ?? null,
        observed_payload_samples: payload?.samples ?? null,
        observed_payload_p95_bytes: payload?.p95_bytes ?? null,
        observed_payload_p99_bytes: payload?.p99_bytes ?? null,
        observed_pool_wait_samples: poolWait?.samples ?? null,
        observed_pool_wait_p95_ms: poolWait?.p95_ms ?? null,
        observed_pool_wait_p99_ms: poolWait?.p99_ms ?? null,
        observed_slow_queries: report.slow_sql.rows.find(match)?.slow_queries ?? null,
      };
    }),
    query_contract: report.query_contract,
    historical_queries: report.historical_queries,
    medium_queries: report.medium_queries,
    db_query_guards: baseline.db_query_guards,
    observed_query_guards: report.guards.checks.map(({ id, count, value, status }) => ({ id, count, value, status })),
    observed_pool: report.pool.checks ?? [],
    failures: report.failures,
    incomplete: report.incomplete,
    warnings: report.warnings,
  };
}
