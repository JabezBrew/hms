"""Isolated deployment process checks for epoch 058 and 059."""

import tarfile

import pytest

from test_current_workflow_schema_compatibility import RECONCILIATION_EPOCH, add_current_migrations
from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import PREDECESSORS, snapshot_archive_fixture
from test_roster_draft_supersession_schema_compatibility import (
    SUPERSESSION_EPOCH,
    SUPERSESSION_MIGRATION,
    add_supersession,
)
from test_roster_price_transfer_schema_compatibility import EXCEPTIONS_EPOCH, add_migrations, release
from test_schema_compatibility_deploy import calls, deploy, environment, install


MOVEMENTS_EPOCH = '202612100058'
REJECTIONS_EPOCH = '202612100059'
MOVEMENTS_MIGRATION = '202612100058_cash_session_movements.sql'
REJECTIONS_MIGRATION = '202612100059_laboratory_specimen_rejections.sql'


def add_healthcare_workflow_migrations(root, epoch):
    add_supersession(root)
    migrations = root / 'backend-rs/migrations'
    (migrations / MOVEMENTS_MIGRATION).write_text('-- fixture only\n')
    if epoch == REJECTIONS_EPOCH:
        (migrations / REJECTIONS_MIGRATION).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(epoch + '\n')


@pytest.mark.parametrize('epoch, predecessor', [
    (MOVEMENTS_EPOCH, SUPERSESSION_EPOCH),
    (REJECTIONS_EPOCH, MOVEMENTS_EPOCH),
])
def test_candidate_requires_exact_breaking_epoch_before_starting(tmp_path, epoch, predecessor):
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_healthcare_workflow_migrations(tmp_path, epoch)
    exact = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {epoch}')
    assert exact.returncode == 0, exact.stderr
    denied = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {predecessor}')
    assert denied.returncode != 0
    assert 'Database has not reached the required runtime schema' in denied.stderr
    (tmp_path / 'ops/compose-v2/runtime-schema-epoch').write_text(predecessor + '\n')
    candidate = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert candidate.stdout.strip() == epoch
    refused = shell(tmp_path, f'hms_require_runtime_compatible "$1" {epoch}')
    assert refused.returncode != 0
    assert 'Runtime is incompatible with the committed database schema' in refused.stderr


@pytest.mark.parametrize('missing', [SUPERSESSION_MIGRATION, MOVEMENTS_MIGRATION, REJECTIONS_MIGRATION])
def test_059_rejects_missing_exact_predecessor_or_own_migration(tmp_path, missing):
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_healthcare_workflow_migrations(tmp_path, REJECTIONS_EPOCH)
    migrations = tmp_path / 'backend-rs/migrations'
    (migrations / missing).unlink()
    (migrations / f'{missing[:12]}_unrelated.sql').write_text('-- fixture substitute\n')
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'Candidate release is missing its required' in result.stderr


@pytest.mark.parametrize('reported_epoch', [REJECTIONS_EPOCH, MOVEMENTS_EPOCH])
def test_059_drains_writers_and_waits_for_exact_post_migration_proof(tmp_path, reported_epoch):
    root = tmp_path / 'release'
    release(root, EXCEPTIONS_EPOCH)
    add_healthcare_workflow_migrations(root, REJECTIONS_EPOCH)
    env = environment(tmp_path, target_epoch=REJECTIONS_EPOCH)
    env.update(PROBE_OUTPUT=MOVEMENTS_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=reported_epoch)
    result = deploy(root, env)
    log = calls(tmp_path)
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('run --rm hms-migrator\n')
    assert (root / '.hms-schema-compatibility.local').read_text() == REJECTIONS_EPOCH + '\n'
    if reported_epoch == REJECTIONS_EPOCH:
        assert result.returncode == 0, result.stderr
        assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    else:
        assert result.returncode != 0
        assert 'up -d --no-deps hms-api' not in log


def test_059_post_commit_failure_keeps_058_writers_stopped(tmp_path):
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    candidate = tmp_path / 'candidate'
    for tree, epoch in ((live, MOVEMENTS_EPOCH), (candidate, REJECTIONS_EPOCH)):
        add_current_migrations(tree, RECONCILIATION_EPOCH)
        add_migrations(tree, EXCEPTIONS_EPOCH)
        add_healthcare_workflow_migrations(tree, epoch)
    with tarfile.open(archive, 'w:gz') as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)
    docker = tmp_path / 'bin/docker'
    code = docker.read_text()
    old_write = "write_text('202611040034')"
    assert code.count(old_write) == 1
    docker.write_text(code.replace(old_write, f"write_text('{REJECTIONS_EPOCH}')"))
    env.update(PROBE_OUTPUT=MOVEMENTS_EPOCH, FAIL_STAGE='migrate', ADVANCE_SCHEMA='1')
    result = install(live, archive, installer, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' in log
    assert 'old-runtime-started' not in log
    assert 'up -d --no-deps hms-api' not in log
    assert 'pg_restore' not in log
    assert 'No database restore was attempted' in result.stderr
    assert (live / 'identity.txt').read_text() == 'candidate'
    assert len(list(tmp_path.glob('hms.pre-deploy-*'))) == 1
