// Exclusive, pre-warmed, seven-role medium-ci only. Each round has 33
// workflow reads. Three roles read the patient list. The 350 timed session
// reads, seven setup identity checks and 140 notification reads are additional.
import { isDeepStrictEqual } from 'node:util';

const AUTH = '/api/v2/auth/me';
const READINESS = '/api/v2/health/ready';
export const MEDIUM_QUERY_CONTRACT = 'medium-ci-v2';
const PROTECTED = 3797;
const LAB_QUERY_LIMITS = { orders: 2, results: 2, specimens: 2, 'test-catalog': 7 };
// Query-name counters are process-wide. Each of the 100 catalog transactions
// takes one policy lock, as do the 100 nursing task, alert and vital reads each.
const FIXED_OPERATION_COUNTS = {
  'laboratory.orders.page': 100,
  'laboratory.results.page': 100,
  'laboratory.specimens.page': 100,
  'laboratory.clinical_catalog.tests': 100,
  'laboratory.clinical.timeout': 100,
  'care.lifecycle.identity': 100,
  'network.publication.lock': 400,
  'care.lifecycle.authority': 100,
  'clinical.prescription.proof.deadline': 100,
};
const REQUESTS = 'hms_api_http_requests_total';
const QUERIES = 'hms_api_http_db_query_count_sum';
const SINGLE = 'hms_api_single_session_probe_requests_total';
const NAMED = 'hms_db_query_duration_seconds_count';

// Only two surface limits and the named probe limit change. The exact
// per-route counts and lower bounds below also apply. Keep May immutable.
export function mediumQueryBudgets(baseline) {
  const limits = { auth_me: 1, laboratory: Object.values(LAB_QUERY_LIMITS).reduce((a, b) => a + b) / 4 };
  return {
    ...baseline,
    surfaces: baseline.surfaces.map(row => Object.hasOwn(limits, row.id)
      ? { ...row, db_queries_per_request_max: limits[row.id] } : row),
    db_query_guards: baseline.db_query_guards.map(row => row.id === 'auth_invalidation_versions'
      ? { ...row, max_delta: PROTECTED, notes: 'Exactly one durable probe per protected request.' } : row),
  };
}

// The historical surfaces cover 2,357 requests. Include all the other
// workload routes when checking session enforcement.
export function protectedRoutes(surfaces) {
  const routes = surfaces.flatMap(({ id, method, route, routes = [route] }) =>
    routes.map(pattern => ({
      method, route: pattern, expected: id === 'auth_me' ? 357 : id === 'patient_list' ? 300 : 100,
    })));
  for (const path of [
    'notifications/counts', 'appointments', 'appointment-types', 'clinics', 'visits', 'triage',
    'patients/:patient_id/clinical/notes', 'nursing/tasks', 'nursing/alerts', 'nursing/vitals',
    'dashboards/admin-v2/capacity', 'staff/directory', 'admin/audit-events', 'system/deployment-capabilities',
  ]) {
    routes.push({ method: 'GET', route: `/api/v2/${path}`, expected: path === 'notifications/counts' ? 140 : 100 });
  }
  return routes;
}

// Newly observed series start at zero. Warmed series must exist on both
// scrapes. A missing, ambiguous or reset counter cannot establish a delta.
// Read the one facility label only to compare the two samples. Never emit it.
function delta(before, after, name, selector, { warm = 0, optional = false, facility } = {}) {
  const labels = Object.entries(selector);
  const scoped = Object.hasOwn(selector, 'route_pattern');
  function sample(snapshot) {
    const rows = snapshot.get(name)?.filter(row => labels.every(([k, v]) => row.labels[k] === v));
    if (!rows?.length) return undefined;
    const [row] = rows;
    if (rows.length !== 1 || Object.keys(row.labels).length !== labels.length + Number(scoped)
        || (scoped && (!facility || facility === '_unknown' || row.labels.facility_safe !== facility))
        || !Number.isSafeInteger(row.value) || row.value < 0) return null;
    return row;
  }
  const start = sample(before);
  const end = sample(after);
  if (start === null || end === null || (start?.value ?? 0) < warm) return null;
  if (!end) return optional && !start ? 0 : null;
  if (start && (start.labels.facility_safe !== end.labels.facility_safe || start.value > end.value)) return null;
  return end.value - (start?.value ?? 0);
}

export function mediumQueryEvidence({ before, after, surfaces, mismatches, failures, incompletes }) {
  if (!before || !after || before.malformed || after.malformed) {
    incompletes.push('Medium query checks require two well-formed metrics snapshots.');
    return null;
  }
  const check = (label, observed, expected, minimum = false) => {
    if (observed === null) {
      incompletes.push(`${label} requires unambiguous monotonic counter evidence.`);
    } else if (minimum ? observed < expected : observed !== expected) {
      failures.push(`${label} recorded ${observed}, expected ${minimum ? 'at least ' : ''}${expected}.`);
    }
    return observed;
  };
  // Route names and query labels come only from the fixed workload or the
  // committed baseline. Never interpolate a label read from a scrape.
  const routes = protectedRoutes(surfaces);
  const facility = before.get(SINGLE)?.find(row => row.labels.route_pattern === AUTH
    && row.labels.status_bucket === '2xx')?.labels.facility_safe;
  // The probe metric is bucketed by status and has no method label. A
  // different response or method must never stand in for an expected 200.
  const methods = new Map(routes.map(({ route, method }) => [route, method]));
  methods.set(READINESS, 'GET');
  for (const row of [...before.get(REQUESTS) ?? [], ...after.get(REQUESTS) ?? []]) {
    const { route, method, status } = row.labels;
    if (methods.has(route) && (methods.get(route) !== method || status !== '200')
        && delta(before, after, REQUESTS, { route, method, status }) !== 0) {
      failures.push('Unexpected method or status on a measured medium route.');
      break;
    }
  }
  const lab = {};
  const result = { laboratory_queries_per_request: LAB_QUERY_LIMITS };
  result.request_query_mismatches = check('Per-response query mismatches',
    /^(0|[1-9]\d*)$/.test(mismatches) && Number.isSafeInteger(Number(mismatches)) ? Number(mismatches) : null, 0);
  let total = 0;
  let single = 0;
  for (const { method, route, expected } of routes) {
    const labels = { method, route, status: '200' };
    const scoped = { route_pattern: route, status_bucket: '2xx' };
    const warm = route === AUTH ? 7 : 0;
    const requests = check(`${route} requests`, delta(before, after, REQUESTS, labels, { warm }), expected);
    const probes = check(`${route} requests with exactly one session probe`,
      delta(before, after, SINGLE, scoped, { warm, facility }), expected);
    const labKey = route.startsWith('/api/v2/laboratory/') ? route.split('/').at(-1) : null;
    const queries = check(`${route} query events`, delta(before, after, QUERIES, labels, { warm }),
      expected * (LAB_QUERY_LIMITS[labKey] ?? 1), route !== AUTH && !labKey);
    total = requests === null || total === null ? null : total + requests;
    single = probes === null || single === null ? null : single + probes;
    if (labKey) lab[labKey] = queries;
    if (route === AUTH) {
      result.auth_me_queries = queries;
      result.auth_me_checkouts = check('Auth/me checkouts',
        delta(before, after, 'hms_db_pool_wait_seconds_count', scoped, { warm, facility }), expected);
      check('Auth/me checkout histogram samples',
        delta(before, after, 'hms_db_pool_wait_seconds_bucket', { ...scoped, le: '+Inf' }, { warm, facility }), expected);
    }
  }
  check('Anonymous readiness requests',
    delta(before, after, REQUESTS, { method: 'GET', route: READINESS, status: '200' }), 1);
  result.protected_requests = check('Protected requests', total, PROTECTED);
  result.single_session_probe_requests = check('Requests with exactly one session probe', single, PROTECTED);
  result.version_queries = check('Durable version queries',
    delta(before, after, NAMED, { query: 'auth.user_auth_versions_for_facility' }, { warm: 7 }), PROTECTED);
  // The May guard names a job. Measure the actual database operations too.
  check('Legacy dashboard refreshes',
    delta(before, after, NAMED, { query: 'dashboard.refresh_snapshot' }, { optional: true }), 0);
  result.projection_refreshes = check('Dashboard projection refreshes',
    delta(before, after, NAMED, { query: 'dashboard.refresh_projection' }, { warm: 1 }), 0);
  result.claimed_projection_refreshes = check('Dashboard claimed projection refreshes',
    delta(before, after, NAMED, { query: 'dashboard.refresh_claimed_projection' }, { optional: true }), 0);
  result.queued_refreshes = check('Dashboard refresh enqueues',
    delta(before, after, NAMED, { query: 'dashboard.queue_projection_refresh' }, { optional: true }), 0);
  result.laboratory_queries = lab;
  result.laboratory_operations = {};
  for (const [query, expected] of Object.entries(FIXED_OPERATION_COUNTS)) {
    result.laboratory_operations[query] = check(query, delta(before, after, NAMED, { query }), expected);
  }
  return result;
}

// Recheck the numeric evidence on the private file at the promotion step.
// A stale May-only or partial aggregate cannot stand in for the fixed run.
function matchingRows(rows, expected, matches) {
  return Array.isArray(rows) && rows.length === expected.length && expected.every(reference => {
    const row = rows.find(item => item.id === reference.id);
    return row && matches(row, reference);
  });
}

export function verifiedMediumQueries(result, baseline) {
  const q = result.medium_queries;
  const history = result.historical_queries;
  const current = mediumQueryBudgets(baseline);
  const routes = protectedRoutes(current.surfaces);
  return result.query_contract === MEDIUM_QUERY_CONTRACT && result.compared_to === baseline.name
    && history?.status === 'fail' && isDeepStrictEqual(history.failures, [
      'Auth/me DB queries/request 1 exceeded budget 0',
      'Laboratory routes DB queries/request 3.25 exceeded budget 2',
      'auth_invalidation_versions count 3,797 exceeded budget 0',
    ])
    && isDeepStrictEqual(history.incomplete, []) && isDeepStrictEqual(history.warnings, [])
    && matchingRows(history.surfaces, baseline.surfaces, (row, ref) =>
      row.db_queries_per_request_max === ref.db_queries_per_request_max
      && row.status === (['auth_me', 'laboratory'].includes(ref.id) ? 'fail' : 'pass'))
    && matchingRows(history.guards, baseline.db_query_guards, (row, ref) =>
      row.budget === (ref.max_delta ?? ref.max_per_route_request)
      && row.status === (ref.id === 'auth_invalidation_versions' ? 'fail' : 'pass'))
    && matchingRows(result.surfaces, current.surfaces, (row, ref) => {
      const paths = ref.routes ?? [ref.route];
      const requests = routes.filter(item => paths.includes(item.route)).reduce((n, item) => n + item.expected, 0);
      const events = row.observed_server_db_queries;
      return row.db_queries_per_request_max === ref.db_queries_per_request_max
        && row.observed_server_requests === requests && Number.isSafeInteger(events)
        && events >= requests && events <= requests * ref.db_queries_per_request_max
        && (ref.id !== 'laboratory' || events === 1300);
    })
    && isDeepStrictEqual(result.db_query_guards, current.db_query_guards)
    && matchingRows(result.observed_query_guards, current.db_query_guards, (row, ref) =>
      row.status === 'pass' && row.value === row.count && row.count === (ref.id === 'auth_invalidation_versions' ? PROTECTED : 0))
    && q?.request_query_mismatches === 0
    && q.protected_requests === PROTECTED && q.single_session_probe_requests === PROTECTED
    && q.version_queries === PROTECTED && q.auth_me_queries === 357 && q.auth_me_checkouts === 357
    && q.projection_refreshes === 0 && q.claimed_projection_refreshes === 0 && q.queued_refreshes === 0
    && isDeepStrictEqual(q.laboratory_queries_per_request, LAB_QUERY_LIMITS)
    && Object.entries(LAB_QUERY_LIMITS).every(([route, n]) => q.laboratory_queries?.[route] === n * 100)
    && isDeepStrictEqual(q.laboratory_operations, FIXED_OPERATION_COUNTS);
}
