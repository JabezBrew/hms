"""Exercise proposed034 deployment fences with isolated process fixtures only.

These mocks do not apply SQL, establish actual layout/guard acceptance or prove
that an already-built033 runtime knows a future epoch. Keep033/032 suites intact.
"""
from pathlib import Path
import tarfile

import pytest

from test_laboratory_catalog_schema_compatibility import (
    LABORATORY_EPOCH,
    LABORATORY_MIGRATION,
    PREDECESSORS as LABORATORY_PREDECESSORS,
    laboratory_release,
    shell,
)
from test_inventory_supplier_schema_compatibility import SUPPLIER_EPOCH
from test_schema_compatibility_deploy import calls, deploy, environment, install, install_fixture


SNAPSHOT_EPOCH = '202611040034'
SNAPSHOT_MIGRATION = '202611040034_laboratory_ordered_definition_snapshots.sql'
PREDECESSORS = [*LABORATORY_PREDECESSORS, SNAPSHOT_MIGRATION]


def snapshot_release(root: Path, declaration: str = SNAPSHOT_EPOCH) -> None:
    laboratory_release(root)
    (root / 'backend-rs/migrations' / SNAPSHOT_MIGRATION).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(declaration + '\n')


@pytest.mark.parametrize('declaration', [SNAPSHOT_EPOCH, LABORATORY_EPOCH, SUPPLIER_EPOCH])
def test_actual_snapshot_migration_requires034_even_with_older_declaration(tmp_path, declaration):
    root = tmp_path / 'release'
    snapshot_release(root, declaration)
    result = shell(root, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode == 0, result.stderr
    assert result.stdout == SNAPSHOT_EPOCH + '\n'


def test_snapshot_database_and_runtime_are_explicitly_recognized(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    result = shell(root, 'hms_validate_database_epoch 202611040034 && hms_require_candidate_schema_ready "$1" 202611040034')
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize('migration', PREDECESSORS)
def test_snapshot_candidate_requires_every_predecessor_and_own_migration(tmp_path, migration):
    root = tmp_path / 'release'
    snapshot_release(root)
    (root / 'backend-rs/migrations' / migration).unlink()
    result = shell(root, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'missing its required breaking migration' in result.stderr


def test_existing033_release_remains_valid_without034_migration(tmp_path):
    root = tmp_path / 'release'
    laboratory_release(root)
    result = shell(root, 'hms_require_candidate_schema_ready "$1" 202611030033')
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize('declaration', [LABORATORY_EPOCH, SUPPLIER_EPOCH])
def test034_candidate_with_older_declaration_never_drains_or_migrates(tmp_path, declaration):
    root = tmp_path / 'release'
    snapshot_release(root, declaration)
    result = deploy(root, environment(tmp_path))
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log


def test034_deploy_drains033_writers_and_starts_only_after034_probe(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path, target_epoch=SNAPSHOT_EPOCH)
    env.update(PROBE_OUTPUT=LABORATORY_EPOCH, ADVANCE_SCHEMA='1')
    result = deploy(root, env)
    assert result.returncode == 0, result.stderr
    log = calls(tmp_path)
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('ps --status running -q hms-api hms-worker')
    assert log.index('ps --status running -q hms-api hms-worker') < log.index('run --rm hms-migrator\n')
    assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    assert (root / '.hms-deploy-attempt.local').read_text() == 'quiescing\n'
    fence = root / '.hms-schema-compatibility.local'
    assert fence.read_text() == SNAPSHOT_EPOCH + '\n'
    assert fence.stat().st_mode & 0o777 == 0o600


def test034_undrained_writer_prevents_migration_and_runtime_start(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path, target_epoch=SNAPSHOT_EPOCH)
    env.update(PROBE_OUTPUT=LABORATORY_EPOCH, ADVANCE_SCHEMA='1', UNDRAINED='1')
    result = deploy(root, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'stop --timeout 60 hms-api hms-worker' in log
    assert (root / '.hms-deploy-attempt.local').read_text() == 'quiescing\n'
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log


@pytest.mark.parametrize('database_epoch', [SUPPLIER_EPOCH, LABORATORY_EPOCH, SNAPSHOT_EPOCH + '\nextra', '202611040035'])
def test034_candidate_stays_stopped_without_exact_post_migration_probe(tmp_path, database_epoch):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path, target_epoch=SNAPSHOT_EPOCH)
    env.update(PROBE_OUTPUT=LABORATORY_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=database_epoch)
    result = deploy(root, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' in log
    assert 'up -d --no-deps hms-api' not in log


def test034_refused_layout_probe_after_migration_keeps_services_stopped(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path, target_epoch=SNAPSHOT_EPOCH)
    env.update(PROBE_OUTPUT=LABORATORY_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_FAIL='1')
    result = deploy(root, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' in log
    assert 'up -d --no-deps hms-api' not in log


def test_supported_old033_candidate_never_drains_or_migrates034_database(tmp_path):
    root = tmp_path / 'release'
    laboratory_release(root)
    env = environment(tmp_path)
    env['PROBE_OUTPUT'] = SNAPSHOT_EPOCH
    result = deploy(root, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log


@pytest.mark.parametrize('database_epoch', [SUPPLIER_EPOCH, LABORATORY_EPOCH, SNAPSHOT_EPOCH + '\nextra', '202611040035'])
def test_skip_migrations_cannot_bypass034_required_schema(tmp_path, database_epoch):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path)
    env.update(PROBE_OUTPUT=database_epoch, HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true')
    result = deploy(root, env, '--skip-migrations')
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log


def test_skip_migrations_requires_positive034_probe_before_runtime_start(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path)
    env.update(PROBE_OUTPUT=SNAPSHOT_EPOCH, HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true')
    result = deploy(root, env, '--skip-migrations')
    assert result.returncode == 0, result.stderr
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' not in log
    assert log.index('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')


def snapshot_archive_fixture(tmp_path):
    live, archive, installer, env = install_fixture(tmp_path, old_epoch=LABORATORY_EPOCH)
    candidate = tmp_path / 'candidate'
    for migration in LABORATORY_PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    for migration in PREDECESSORS:
        (candidate / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    (candidate / 'ops/compose-v2/runtime-schema-epoch').write_text(SNAPSHOT_EPOCH + '\n')
    with tarfile.open(archive, 'w:gz') as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)
    docker = tmp_path / 'bin/docker'
    source = docker.read_text()
    previous = "write_text('202610170028')"
    assert source.count(previous) == 1
    docker.write_text(source.replace(previous, "write_text('202611040034')"))
    env['PROBE_OUTPUT'] = LABORATORY_EPOCH
    return live, archive, installer, env


@pytest.mark.parametrize('failure', ['committed034', 'probe_error', 'probe_malformed'])
def test034_archive_postcommit_failure_keeps033_runtime_stopped_and_never_restores_DB(tmp_path, failure):
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    env.update(FAIL_STAGE='migrate', ADVANCE_SCHEMA='1')
    if failure == 'probe_error':
        env['ROLLBACK_PROBE_FAIL'] = '1'
    if failure == 'probe_malformed':
        env['ROLLBACK_PROBE_OUTPUT'] = SNAPSHOT_EPOCH + '\nextra'
    result = install(live, archive, installer, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' in log
    assert (live / 'identity.txt').read_text() == 'candidate'
    assert len(list(tmp_path.glob('hms.pre-deploy-*'))) == 1
    assert 'old-runtime-started' not in log
    assert 'up -d --no-deps hms-api' not in log
    assert 'No database restore was attempted' in result.stderr
    assert 'pg_restore' not in log


def test034_archive_precommit_failure_recovers_only_verified_compatible033_source_without_DB_restore(tmp_path):
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    env['FAIL_STAGE'] = 'migrate'
    result = install(live, archive, installer, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert (live / 'identity.txt').read_text() == 'old'
    assert log.count('old-runtime-started') == 1
    assert log.count('run --rm hms-migrator\n') == 1
    assert 'pg_restore' not in log
    assert len(list(tmp_path.glob('hms.failed-deploy-*'))) == 1
