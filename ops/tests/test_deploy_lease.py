from __future__ import annotations

import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time

import pytest

from deployment_fixtures import copy_lease_helper
from test_schema_compatibility_deploy import REPO, calls, deploy, environment, release


def wait_for(path: Path, process: subprocess.Popen) -> None:
    until = time.monotonic() + 5
    while not path.exists():
        assert process.poll() is None, 'lease holder must reach its actual barrier'
        assert time.monotonic() < until, 'bounded fixture barrier'
        time.sleep(0.01)


def holder(tmp: Path):
    helper = copy_lease_helper(tmp / 'holder', tmp / '.hms-deploy-state/deploy.lock')
    ready, finish = tmp / 'ready', tmp / 'finish'
    script = tmp / 'hold.py'
    script.write_text('''import pathlib, sys, time
ready, finish = map(pathlib.Path, sys.argv[1:])
ready.write_text('ready')
until = time.monotonic() + 12
while not finish.exists():
    if time.monotonic() > until: raise SystemExit(2)
    time.sleep(.01)
''')
    process = subprocess.Popen([sys.executable, str(helper), '--', sys.executable, str(script), str(ready), str(finish)],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    wait_for(ready, process)
    return helper, process, finish


def probe(helper: Path, *command: str, env=None, pass_fds=()):
    return subprocess.run([sys.executable, str(helper), '--', *command], env=env,
                          pass_fds=pass_fds, capture_output=True, text=True, timeout=10)


def test_actual_kernel_lease_rejects_parallel_and_forged_environment_then_releases(tmp_path):
    helper, process, finish = holder(tmp_path)
    try:
        marker = tmp_path / 'forbidden'
        env = os.environ.copy()
        env['HMS_DEPLOY_LEASE_FD'] = '198'
        blocked = probe(helper, sys.executable, '-c', f'open({str(marker)!r},"w").close()', env=env)
        assert blocked.returncode == 75
        assert not marker.exists()
        # A real but unrelated inherited descriptor is also not a lease.
        with (tmp_path / 'unrelated').open('w') as other:
            env['HMS_DEPLOY_LEASE_FD'] = str(other.fileno())
            assert probe(helper, sys.executable, '-c', 'pass', env=env, pass_fds=(other.fileno(),)).returncode == 75
    finally:
        finish.touch()
        assert process.wait(timeout=5) == 0
    assert probe(helper, sys.executable, '-c', 'pass').returncode == 0
    assert (tmp_path / '.hms-deploy-state/deploy.lock').exists(), 'kernel lease never unlinks a persistent lock inode'


def test_nested_real_shell_entrypoints_retain_actual_same_file_lease(tmp_path):
    helper = copy_lease_helper(tmp_path / 'release', tmp_path / '.hms-deploy-state/deploy.lock')
    nested = tmp_path / 'nested.sh'
    nested.write_text(f'''#!/bin/sh
set -eu
python3 '{helper}' --check
python3 '{helper}' -- /bin/sh -c 'python3 "{helper}" --check'
''')
    assert probe(helper, '/bin/sh', str(nested)).returncode == 0


def test_legacy_lock_is_rejected_without_pid_inference_deletion_or_new_lease(tmp_path):
    helper = copy_lease_helper(tmp_path / 'release', tmp_path / '.hms-deploy-state/deploy.lock')
    legacy = tmp_path / 'legacy-deploy.lock'
    legacy.mkdir()
    (legacy / 'info').write_text('runner_pid=99999999\n')
    result = probe(helper, sys.executable, '-c', 'pass')
    assert result.returncode == 75
    assert 'operator review' in result.stderr
    assert (legacy / 'info').read_text() == 'runner_pid=99999999\n'
    assert not (tmp_path / '.hms-deploy-state').exists()


@pytest.mark.parametrize('entrypoint', ['compose', 'free_testing'])
def test_all_advertised_host_entrypoints_reject_a_concurrent_kernel_lease_before_mutation(tmp_path, entrypoint):
    live = tmp_path / 'release'
    release(live)
    env = environment(tmp_path)
    env['ENV_FILE'] = str(live / 'ops/compose-v2/.env')
    if entrypoint == 'free_testing':
        wrapper = live / 'ops/free-testing/deploy.sh'
        wrapper.parent.mkdir()
        shutil.copy2(REPO / 'ops/free-testing/deploy.sh', wrapper)
        # Isolate the lease from the separate no-write configuration checks.
        (wrapper.parent / 'prepare-env.py').write_text('raise SystemExit(0)\n')
        command = [str(wrapper), '--local-only', '--prebuilt-bundle', str(live / 'bundle')]
    else:
        command = [str(live / 'ops/compose-v2/deploy.sh'), '--skip-pull']
    _, process, finish = holder(tmp_path)
    try:
        result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=8)
        assert result.returncode == 75
        assert calls(tmp_path) == '', 'no container, migration or runtime mutation occurs while another deployment owns the lease'
        assert not (live / '.hms-deploy-attempt.local').exists()
    finally:
        finish.touch()
        assert process.wait(timeout=5) == 0


@pytest.mark.parametrize('unsafe', ['file_symlink', 'directory_symlink', 'public_file', 'public_directory'])
def test_unsafe_shared_lease_paths_fail_closed_without_changing_them(tmp_path, unsafe):
    path = tmp_path / '.hms-deploy-state/deploy.lock'
    helper = copy_lease_helper(tmp_path / 'release', path)
    target = tmp_path / 'unrelated'
    target.write_text('preserve')
    if unsafe == 'directory_symlink':
        path.parent.symlink_to(tmp_path)
    else:
        path.parent.mkdir(mode=0o700)
        if unsafe == 'file_symlink': path.symlink_to(target)
        else:
            path.touch(mode=0o600)
            if unsafe == 'public_file': path.chmod(0o644)
            else: path.parent.chmod(0o755)
    assert probe(helper, sys.executable, '-c', 'pass').returncode == 75
    assert target.read_text() == 'preserve'


def test_killed_supervisor_cannot_unlock_a_still_running_deployment_child(tmp_path):
    helper, process, finish = holder(tmp_path)
    try:
        process.kill()
        assert process.wait(timeout=5) == -signal.SIGKILL
        assert probe(helper, sys.executable, '-c', 'pass').returncode == 75
    finally:
        finish.touch()
    # The child carries the same kernel file description; release requires its
    # actual exit, never a stale PID cleanup/reused PID decision.
    until = time.monotonic() + 5
    while probe(helper, sys.executable, '-c', 'pass').returncode != 0:
        assert time.monotonic() < until
        time.sleep(.01)


def test_competing_compose_deploy_cannot_migrate_during_recovery(tmp_path):
    live = tmp_path / 'previous'
    release(live)
    candidate = tmp_path / 'competitor'
    release(candidate)
    env = environment(tmp_path)
    env.update(PROBE_OUTPUT='202610170028', HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true')
    docker = tmp_path / 'bin/docker'
    # Launch a competing deployment from within the actual probe window.
    script = docker.read_text().replace("if 'schema-compatibility' in a:", f"""
if 'schema-compatibility' in a and not os.getenv('COMPETING'):
    import subprocess
    env = os.environ.copy()
    env.pop('HMS_DEPLOY_LEASE_FD', None)
    env.update(COMPETING='1', ADVANCE_SCHEMA='1')
    result = subprocess.run([{str(candidate / 'ops/compose-v2/deploy.sh')!r}, '--skip-pull', '--skip-healthcheck'],
                            env=env, capture_output=True, timeout=8)
    with open({str(tmp_path / 'competitor-status')!r}, 'a') as status:
        print(result.returncode, file=status)
if 'schema-compatibility' in a:""")
    docker.write_text(script)
    result = deploy(live, env, '--skip-migrations')
    assert result.returncode == 0, result.stderr
    assert (tmp_path / 'competitor-status').read_text().splitlines() == ['75', '75']
    assert 'up -d --no-deps hms-api' in calls(tmp_path)
    assert not Path(env['DATABASE_EPOCH_FILE']).exists()


def test_skip_migration_runtime_replacement_failure_records_durable_intent(tmp_path):
    live = tmp_path / 'release'
    release(live)
    env = environment(tmp_path)
    env.update(HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true', PROBE_OUTPUT='202610170028')
    docker = tmp_path / 'bin/docker'
    source = docker.read_text()
    source = source.replace("if 'config' in a:", "if 'up' in a and 'hms-api' in a: sys.exit(17)\nif 'config' in a:")
    docker.write_text(source)
    result = deploy(live, env, '--skip-migrations')
    assert result.returncode != 0
    assert 'up -d --no-deps hms-api hms-worker frontend' in calls(tmp_path)
    assert (live / '.hms-deploy-attempt.local').read_text().strip() == 'quiescing'


@pytest.mark.parametrize('missing_migration', ['202610170023_treatment_course_windows.sql', '202610170024_referral_response_records.sql', '202610170025_admission_moves.sql', '202610170026_referral_consultation_starts.sql', '202610170027_organization_unit_lifecycle.sql', '202610170028_storage_location_lifecycle.sql'])
def test_declared_new_runtime_with_missing_migration_cannot_drain_migrate_or_start(tmp_path, missing_migration):
    root = tmp_path / 'release'
    release(root)
    (root / 'backend-rs/migrations' / missing_migration).unlink()
    result = deploy(root, environment(tmp_path))
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log
