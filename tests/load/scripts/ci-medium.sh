#!/usr/bin/env bash
# Local CI for the isolated, read-only Rust V2 medium workload.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

if (( $# != 0 )) && [[ $# != 2 || "${1:-}" != --min-free-gib || ! "${2:-}" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "Usage: ci-medium.sh [--min-free-gib NUMBER]" >&2
  exit 2
fi
environment=$(printf '%s' "${HMS_ENV:-}" | tr '[:upper:]' '[:lower:]')
if [[ -n "${HMS_TEST_DATABASE_URL+x}" || "$environment" =~ ^[[:space:]]*production[[:space:]]*$ ]]; then
  echo "Medium CI requires an isolated local test database outside production." >&2
  exit 2
fi
target="${HMS_CARGO_TARGET:-$(git config --local --get hms.cargoTarget || true)}"
if [[ "$target" != /* ]] || ! command -v k6 >/dev/null; then
  echo "Set HMS_CARGO_TARGET to the existing shared target (or configure hms.cargoTarget) and install k6." >&2
  exit 2
fi

# A developer's staging profile, credentials and k6 sinks must never control CI.
for key in "${!HMS_LOAD_@}" "${!K6_@}"; do
  unset "$key"
done
node --test tests/load/scripts/*.test.mjs

tmp=$(cd "${TMPDIR:-/tmp}" && pwd -P)
run=$(mktemp -d "$tmp/hms-medium-ci.XXXXXXXX")
trap 'rm -rf -- "${run:?}/private"; rmdir "$run" 2>/dev/null || true' EXIT
mkdir "$run/private"
export HMS_LOAD_MEDIUM_DIR="$run/private" HMS_PERF_SEED_SCALE=medium
status=0
python3 scripts/test-rust.py --target-dir "$target" "$@" -- \
  -p hms-api --test phase4_medium -- --include-ignored --test-threads=1 || status=$?

# A failed run can still have a useful diagnostic. A successful exit alone
# cannot prove that Cargo selected the ignored test or that evidence is complete.
if (( status != 0 )) && [[ ! -f "$run/private/aggregate.json" ]]; then
  exit "$status"
fi
node --input-type=module - "$status" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { verifiedMediumQueries } from './tests/load/scripts/medium-query-evidence.mjs';

const status = Number(process.argv[2]);
const source = path.join(process.env.HMS_LOAD_MEDIUM_DIR, 'aggregate.json');
try {
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error();
  const result = JSON.parse(fs.readFileSync(source, 'utf8'));
  if (result.schema_version !== 1 || result.name !== 'rust-v2-medium-ci' ||
      result.environment.profile !== 'medium-ci' || result.environment.kind !== 'synthetic' ||
      result.environment.writes !== 'disabled') throw new Error();

  if (['fail', 'warn', 'incomplete'].includes(result.status)) {
    const diagnostic = path.resolve(path.dirname(source), '..', 'diagnostic.json');
    fs.renameSync(source, diagnostic);
    console.error(`medium-ci ${result.status}. No baseline accepted.`);
    console.error(`diagnostic=${diagnostic}`);
    process.exitCode = status || 1;
  } else {
    const summary = result.observed_summary;
    const dashboard = result.surfaces.find(row => row.k6_metric === 'hms_dashboard_snapshot');
    const roles = ['nurse', 'doctor', 'reception', 'lab', 'pharmacy', 'billing', 'admin'];
    const baseline = JSON.parse(fs.readFileSync('tests/load/baselines/rust-v2-vps-edge-https-stress-after-auth-invalidation-cache.json', 'utf8'));
    if (status !== 0 || !verifiedMediumQueries(result, baseline) || result.status !== 'pass' || result.data_scale.label !== 'medium' ||
        result.data_scale.patients !== 2500 || result.data_scale.clinical_notes !== 8000 ||
        result.role_accounts_verified !== roles.length || roles.some(role => result.workflows[role] !== 100) ||
        result.http_requests !== 3798 || summary.checks_passed !== result.http_requests ||
        summary.checks_failed !== 0 || summary.http_failure_rate !== 0 || summary.hms_error_rate !== 0 ||
        result.dashboard_successful_reads !== 100 || dashboard.observed_samples !== 100 ||
        dashboard.observed_server_requests !== 100 || !Number.isFinite(dashboard.observed_p95_ms) ||
        !Number.isFinite(dashboard.observed_p99_ms) || dashboard.observed_p95_ms <= 0 ||
        dashboard.observed_p99_ms < dashboard.observed_p95_ms ||
        dashboard.observed_p95_ms > 150 || dashboard.observed_p99_ms >= 250 ||
        [result.failures, result.warnings, result.incomplete].some(rows => !Array.isArray(rows) || rows.length)) {
      throw new Error();
    }
    const destination = path.resolve(path.dirname(source), '..', 'aggregate.json');
    fs.renameSync(source, destination);
    console.log(`medium-ci-v2 passed, historical query budgets failed, dashboard p95 ${dashboard.observed_p95_ms} ms, p99 ${dashboard.observed_p99_ms} ms`);
    console.log(`aggregate=${destination}`);
  }
} catch {
  console.error('Missing or invalid medium-ci evidence. No baseline accepted.');
  process.exitCode = status || 1;
}
NODE
