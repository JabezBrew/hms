"""Local process tests for epoch 035 admission and rollback decisions."""

import tarfile

import pytest

from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import (
    PREDECESSORS,
    SNAPSHOT_EPOCH,
    snapshot_archive_fixture,
    snapshot_release,
)
from test_schema_compatibility_deploy import calls, deploy, environment, install


DEFINITIONS_EPOCH = '202611050035'
DEFINITIONS_MIGRATION = '202611050035_laboratory_test_definitions.sql'


def add_definitions_migration(root, declaration=DEFINITIONS_EPOCH):
    (root / 'backend-rs/migrations' / DEFINITIONS_MIGRATION).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(declaration + '\n')


@pytest.mark.parametrize('migration', [*PREDECESSORS, DEFINITIONS_MIGRATION])
def test_035_candidate_requires_its_complete_predecessor_chain(tmp_path, migration):
    snapshot_release(tmp_path)
    add_definitions_migration(tmp_path)
    (tmp_path / 'backend-rs/migrations' / migration).unlink()
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'missing its required breaking migration' in result.stderr


def test_035_migration_cannot_be_installed_by_a_034_runtime_declaration(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    add_definitions_migration(root, SNAPSHOT_EPOCH)
    assert shell(root, 'hms_candidate_breaking_epoch "$1"').stdout.strip() == DEFINITIONS_EPOCH
    result = deploy(root, environment(tmp_path))
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log


def test_old_034_source_refuses_a_live_035_epoch(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    env = environment(tmp_path)
    env['PROBE_OUTPUT'] = DEFINITIONS_EPOCH
    result = deploy(root, env)
    assert result.returncode != 0
    assert 'Runtime is incompatible with the committed database schema' in result.stderr
    assert 'stop --timeout' not in calls(tmp_path)


@pytest.mark.parametrize('post_migration_epoch', [DEFINITIONS_EPOCH, SNAPSHOT_EPOCH])
def test_035_release_drains_and_requires_the_post_migration_epoch(tmp_path, post_migration_epoch):
    root = tmp_path / 'release'
    snapshot_release(root)
    add_definitions_migration(root)
    env = environment(tmp_path, target_epoch=DEFINITIONS_EPOCH)
    env.update(PROBE_OUTPUT=SNAPSHOT_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=post_migration_epoch)
    result = deploy(root, env)
    log = calls(tmp_path)
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('run --rm hms-migrator\n')
    assert (root / '.hms-schema-compatibility.local').read_text() == DEFINITIONS_EPOCH + '\n'
    if post_migration_epoch == DEFINITIONS_EPOCH:
        assert result.returncode == 0, result.stderr
        assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    else:
        assert result.returncode != 0
        assert 'up -d --no-deps hms-api' not in log


def test_skip_migrations_still_requires_035(tmp_path):
    root = tmp_path / 'release'
    snapshot_release(root)
    add_definitions_migration(root)
    env = environment(tmp_path)
    env.update(PROBE_OUTPUT=SNAPSHOT_EPOCH, HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true')
    result = deploy(root, env, '--skip-migrations')
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log


def test_035_post_commit_failure_never_restarts_034_or_restores_database(tmp_path):
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    (live / 'ops/compose-v2/runtime-schema-epoch').write_text(SNAPSHOT_EPOCH + '\n')
    candidate = tmp_path / 'candidate'
    add_definitions_migration(candidate)
    with tarfile.open(archive, 'w:gz') as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)
    docker = tmp_path / 'bin/docker'
    code = docker.read_text()
    old_write = f"write_text('{SNAPSHOT_EPOCH}')"
    assert code.count(old_write) == 1
    docker.write_text(code.replace(old_write, f"write_text('{DEFINITIONS_EPOCH}')"))
    env.update(PROBE_OUTPUT=SNAPSHOT_EPOCH, FAIL_STAGE='migrate', ADVANCE_SCHEMA='1')
    result = install(live, archive, installer, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' in log
    assert 'old-runtime-started' not in log
    assert 'up -d --no-deps hms-api' not in log
    assert 'pg_restore' not in log
    assert (live / 'identity.txt').read_text() == 'candidate'
    assert len(list(tmp_path.glob('hms.pre-deploy-*'))) == 1
    assert 'No database restore was attempted' in result.stderr
