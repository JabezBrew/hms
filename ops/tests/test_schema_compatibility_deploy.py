from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
from deployment_fixtures import copy_lease_helper


REPO = Path(__file__).resolve().parents[2]
TREATMENT_EPOCH = '202610170023'
REFERRAL_EPOCH = '202610170024'
ADMISSION_EPOCH = '202610170025'
CONSULTATION_EPOCH = '202610170026'
OLD_EPOCH = '202610170027'
EPOCH = '202610170028'


def executable(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    path.chmod(0o755)


def release(root: Path, *, declared: bool = True) -> None:
    copy_lease_helper(root, root.parent / '.hms-deploy-state/deploy.lock')
    for relative in ['ops/compose-v2/deploy.sh', 'ops/compose-v2/redis-profile.sh', 'ops/schema-compatibility.sh']:
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(REPO / relative, target)
    (root / 'ops/compose-v2/compose.yml').write_text('services: {}\n')
    (root / 'ops/compose-v2/.env').write_text('CLIENT_DOMAIN=synthetic.example.invalid\nHMS_ENV=staging\n')
    migrations = root / 'backend-rs/migrations'
    migrations.mkdir(parents=True)
    (migrations / f'{TREATMENT_EPOCH}_treatment_course_windows.sql').write_text('-- fixture only\n')
    (migrations / f'{REFERRAL_EPOCH}_referral_response_records.sql').write_text('-- fixture only\n')
    (migrations / f'{ADMISSION_EPOCH}_admission_moves.sql').write_text('-- fixture only\n')
    (migrations / f'{CONSULTATION_EPOCH}_referral_consultation_starts.sql').write_text('-- fixture only\n')
    (migrations / f'{OLD_EPOCH}_organization_unit_lifecycle.sql').write_text('-- fixture only\n')
    (migrations / f'{EPOCH}_storage_location_lifecycle.sql').write_text('-- fixture only\n')
    if declared:
        (root / 'ops/compose-v2/runtime-schema-epoch').write_text(EPOCH + '\n')


def environment(tmp: Path, *, target_epoch: str = EPOCH) -> dict[str, str]:
    binary = tmp / 'bin'
    binary.mkdir()
    executable(binary / 'docker', f'''#!{sys.executable}
import os, pathlib, sys
a = sys.argv[1:]
with open(os.environ['DOCKER_LOG'], 'a') as log:
    log.write(' '.join(a) + '\\n')
def fail(stage):
    if os.environ.get('FAIL_STAGE') == stage:
        sys.exit(17)
if a[0] == 'inspect':
    print('healthy'); sys.exit(0)
if a[-3:] == ['config', '--format', 'json']:
    import json
    print(json.dumps(dict(services=dict.fromkeys(('hms-api', 'hms-worker', 'hms-migrator'), dict()))))
    sys.exit(0)
if 'config' in a:
    print('name: synthetic-test\\nservices: {{}}'); sys.exit(0)
if 'build' in a:
    fail('build'); sys.exit(0)
if 'up' in a and 'caddy' in a:
    fail('edge'); sys.exit(0)
if 'stop' in a:
    fail('stop'); sys.exit(0)
if 'ps' in a:
    if '--status' in a:
        if os.environ.get('UNDRAINED'): print('synthetic-running-writer')
    else: print('synthetic-container')
    sys.exit(0)
if 'check-db' in a:
    fail('check_db'); sys.exit(0)
if 'schema-compatibility' in a:
    state = pathlib.Path(os.environ['DATABASE_EPOCH_FILE'])
    after = state.exists()
    if after and os.environ.get('ROLLBACK_PROBE_FAIL'): sys.exit(18)
    print(os.environ.get('ROLLBACK_PROBE_OUTPUT', state.read_text().strip()) if after else os.environ.get('PROBE_OUTPUT', '0'))
    fail('probe'); sys.exit(0)
if 'run' in a:
    if os.environ.get('ADVANCE_SCHEMA'):
        pathlib.Path(os.environ['DATABASE_EPOCH_FILE']).write_text('{target_epoch}')
    fail('migrate'); sys.exit(0)
sys.exit(0)
''')
    executable(binary / 'curl', '#!/bin/sh\nexit 0\n')
    executable(binary / 'git', '#!/bin/sh\nprintf synthetic-build\\n\n')
    env = os.environ.copy()
    for key in ['ENV_FILE', 'COMPOSE_FILE', 'COMPOSE_FILES', 'HMS_DATABASE_URL', 'SKIP_MIGRATIONS',
                'HMS_SCHEMA_FENCE_FILE', 'HMS_DEPLOY_ATTEMPT_FILE', 'HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED']:
        env.pop(key, None)
    env.update(PATH=str(binary) + os.pathsep + env['PATH'], DATABASE_MODE='compose-postgres',
               HMS_BUILD_SHA='synthetic-build', PUBLIC_HEALTHCHECK_MODE='skip',
               DOCKER_LOG=str(tmp / 'docker.log'), DATABASE_EPOCH_FILE=str(tmp / 'database-epoch'))
    return env


def calls(tmp: Path) -> str:
    log = tmp / 'docker.log'
    return log.read_text() if log.exists() else ''


def deploy(root: Path, env: dict[str, str], *options: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([str(root / 'ops/compose-v2/deploy.sh'), '--skip-pull', '--skip-healthcheck', *options],
                          env=env, text=True, capture_output=True, timeout=15)


def test_deploy_builds_and_checks_before_durable_intent_drain_and_migration(tmp_path):
    root = tmp_path / 'release'
    release(root)
    env = environment(tmp_path)
    env['ADVANCE_SCHEMA'] = '1'
    result = deploy(root, env)
    assert result.returncode == 0, result.stderr
    log = calls(tmp_path)
    assert log.index('build hms-api frontend') < log.index('hms-migrator check-db') < log.index('hms-migrator schema-compatibility')
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('ps --status running -q hms-api hms-worker')
    assert log.index('ps --status running -q hms-api hms-worker') < log.index('run --rm hms-migrator\n') < log.index('up -d --no-deps hms-api')
    assert (root / '.hms-deploy-attempt.local').read_text() == 'quiescing\n'
    fence = root / '.hms-schema-compatibility.local'
    assert fence.read_text() == EPOCH + '\n'
    assert fence.stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize('stage', ['build', 'check_db', 'probe'])
def test_prequiesce_failure_never_stops_existing_writers(tmp_path, stage):
    root = tmp_path / 'release'
    release(root)
    env = environment(tmp_path)
    env['FAIL_STAGE'] = stage
    assert deploy(root, env).returncode != 0
    assert 'stop --timeout' not in calls(tmp_path)
    assert 'run --rm hms-migrator\n' not in calls(tmp_path)
    assert not (root / '.hms-deploy-attempt.local').exists()


@pytest.mark.parametrize('probe', ['', 'unknown', EPOCH + '\nextra', '-1'])
def test_malformed_probe_fails_before_quiesce(tmp_path, probe):
    root = tmp_path / 'release'
    release(root)
    env = environment(tmp_path)
    env['PROBE_OUTPUT'] = probe
    assert deploy(root, env).returncode != 0
    assert 'stop --timeout' not in calls(tmp_path)


def test_running_writer_blocks_migration_after_durable_intent(tmp_path):
    root = tmp_path / 'release'
    release(root)
    env = environment(tmp_path)
    env['UNDRAINED'] = '1'
    assert deploy(root, env).returncode != 0
    assert (root / '.hms-deploy-attempt.local').read_text() == 'quiescing\n'
    assert 'run --rm hms-migrator\n' not in calls(tmp_path)
    assert 'up -d --no-deps hms-api' not in calls(tmp_path)


def test_missing_runtime_declaration_cannot_infer_compatibility_from_migration_file(tmp_path):
    root = tmp_path / 'release'
    release(root, declared=False)
    result = deploy(root, environment(tmp_path))
    assert result.returncode != 0
    assert 'incompatible' in result.stderr
    assert 'stop --timeout' not in calls(tmp_path)


@pytest.mark.parametrize('declaration', ['', 'unknown', EPOCH + '\nextra', '202610180024'])
def test_malformed_candidate_declaration_is_never_treated_as_epoch_zero(tmp_path, declaration):
    root = tmp_path / 'release'
    release(root)
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(declaration)
    assert deploy(root, environment(tmp_path)).returncode != 0
    assert 'stop --timeout' not in calls(tmp_path)
    assert 'run --rm hms-migrator\n' not in calls(tmp_path)


def test_skip_migrations_does_not_bypass_committed_schema_compatibility(tmp_path):
    root = tmp_path / 'release'
    release(root, declared=False)
    env = environment(tmp_path)
    env.update(PROBE_OUTPUT=EPOCH, HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true')
    assert deploy(root, env, '--skip-migrations').returncode != 0
    assert 'up -d --no-deps hms-api' not in calls(tmp_path)


@pytest.mark.parametrize('epoch', ['0', TREATMENT_EPOCH, REFERRAL_EPOCH, ADMISSION_EPOCH, CONSULTATION_EPOCH, OLD_EPOCH, 'unknown', EPOCH + '\nextra', '202610180024'])
def test_post_migration_schema_must_be_confirmed_before_starting_new_runtime(tmp_path, epoch):
    root = tmp_path / 'release'
    release(root)
    env = environment(tmp_path)
    env.update(ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=epoch)
    assert deploy(root, env).returncode != 0
    assert 'run --rm hms-migrator\n' in calls(tmp_path)
    assert 'up -d --no-deps hms-api' not in calls(tmp_path)


@pytest.mark.parametrize('database_epoch', ['0', TREATMENT_EPOCH, REFERRAL_EPOCH, ADMISSION_EPOCH, CONSULTATION_EPOCH, OLD_EPOCH])
def test_skip_migrations_cannot_start_new_runtime_before_required_schema(tmp_path, database_epoch):
    root = tmp_path / 'release'
    release(root)
    env = environment(tmp_path)
    env.update(HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true', PROBE_OUTPUT=database_epoch)
    assert deploy(root, env, '--skip-migrations').returncode != 0
    assert 'stop --timeout' not in calls(tmp_path)
    assert 'up -d --no-deps hms-api' not in calls(tmp_path)


def release_pair(tmp: Path, *, old_epoch: str):
    """Stage independent trees and use a single simulated database across both."""
    previous, candidate = tmp / 'previous', tmp / 'candidate'
    release(previous)
    release(candidate)
    (previous / 'ops/compose-v2/runtime-schema-epoch').write_text(old_epoch + '\n')
    return previous, candidate


def assert_failed_upgrade_stays_stopped(previous, candidate, target_epoch, **probe):
    """Failure after commit must fence an explicit attempt to restart the old release."""
    tmp = candidate.parent
    env = environment(tmp, target_epoch=target_epoch)
    env.update(PROBE_OUTPUT=(previous / 'ops/compose-v2/runtime-schema-epoch').read_text().strip(),
               FAIL_STAGE='migrate', ADVANCE_SCHEMA='1', **probe)
    assert deploy(candidate, env).returncode != 0
    assert Path(env['DATABASE_EPOCH_FILE']).read_text() == target_epoch
    assert (candidate / '.hms-deploy-attempt.local').read_text() == 'quiescing\n'
    assert (candidate / '.hms-schema-compatibility.local').read_text() == (
        candidate / 'ops/compose-v2/runtime-schema-epoch'
    ).read_text()

    # Explicit recovery probes the database before it may start any writers.
    env.pop('FAIL_STAGE')
    env.pop('ADVANCE_SCHEMA')
    env['HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED'] = 'true'
    assert deploy(previous, env, '--skip-migrations').returncode != 0
    log = calls(tmp)
    assert log.count('run --rm hms-migrator\n') == 1
    assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility')
    assert 'up -d --no-deps hms-api' not in log
    assert 'pg_restore' not in log
