"""Verify deploy fencing for the transfer, template and reconciliation epochs."""

import tarfile

import pytest

from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import (
    PREDECESSORS,
    snapshot_archive_fixture,
    snapshot_release,
)
from test_laboratory_test_definitions_schema_compatibility import (
    DEFINITIONS_EPOCH,
    DEFINITIONS_MIGRATION,
    add_definitions_migration,
)
from test_schema_compatibility_deploy import calls, deploy, environment, install


TRANSFER_EPOCH = '202612100036'
TEMPLATES_EPOCH = '202612100042'
RECONCILIATION_EPOCH = '202612100043'
MIGRATION_SEQUENCE = [
    '202612100036_stock_transfer_custody.sql',
    '202612100037_department_rosters.sql',
    '202612100038_nhis_remittance_settlement.sql',
    '202612100039_outpatient_handovers.sql',
    '202612100040_configured_charts.sql',
    '202612100041_admission_advisory_inbox.sql',
    '202612100042_clinical_note_template_governance.sql',
    '202612100043_controlled_stock_reconciliation.sql',
]


def add_current_migrations(root, epoch):
    add_definitions_migration(root)
    for migration in MIGRATION_SEQUENCE:
        if migration[:12] <= epoch:
            (root / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(epoch + '\n')


def current_release(root, epoch):
    snapshot_release(root)
    add_current_migrations(root, epoch)


@pytest.mark.parametrize('epoch, predecessor', [
    (TRANSFER_EPOCH, DEFINITIONS_EPOCH),
    (TEMPLATES_EPOCH, TRANSFER_EPOCH),
    (RECONCILIATION_EPOCH, TEMPLATES_EPOCH),
])
def test_candidate_requires_its_exact_breaking_epoch(tmp_path, epoch, predecessor):
    current_release(tmp_path, epoch)
    admitted = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {epoch}')
    old_database = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {predecessor}')
    assert admitted.returncode == 0, admitted.stderr
    assert old_database.returncode != 0
    assert 'Database has not reached the required runtime schema' in old_database.stderr

    (tmp_path / 'ops/compose-v2/runtime-schema-epoch').write_text(predecessor + '\n')
    candidate = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    refused = shell(tmp_path, f'hms_require_runtime_compatible "$1" {epoch}')
    assert candidate.stdout.strip() == epoch
    assert 'Runtime is incompatible with the committed database schema' in refused.stderr


@pytest.mark.parametrize('epoch', [TRANSFER_EPOCH, TEMPLATES_EPOCH, RECONCILIATION_EPOCH])
def test_candidate_refuses_missing_own_migration(tmp_path, epoch):
    current_release(tmp_path, epoch)
    own_migration = next(migration for migration in MIGRATION_SEQUENCE if migration.startswith(epoch))
    (tmp_path / 'backend-rs/migrations' / own_migration).unlink()
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'missing its required breaking migration' in result.stderr


@pytest.mark.parametrize('migration', [*PREDECESSORS, DEFINITIONS_MIGRATION, *MIGRATION_SEQUENCE[:-1]])
def test_043_refuses_every_missing_predecessor(tmp_path, migration):
    current_release(tmp_path, RECONCILIATION_EPOCH)
    (tmp_path / 'backend-rs/migrations' / migration).unlink()
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'missing its required breaking migration' in result.stderr


@pytest.mark.parametrize('post_migration_epoch', [RECONCILIATION_EPOCH, TEMPLATES_EPOCH])
def test_043_drains_and_requires_exact_post_migration_probe(tmp_path, post_migration_epoch):
    root = tmp_path / 'release'
    current_release(root, RECONCILIATION_EPOCH)
    env = environment(tmp_path, target_epoch=RECONCILIATION_EPOCH)
    env.update(PROBE_OUTPUT=TEMPLATES_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=post_migration_epoch)
    result = deploy(root, env)
    log = calls(tmp_path)
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('run --rm hms-migrator\n')
    assert (root / '.hms-schema-compatibility.local').read_text() == RECONCILIATION_EPOCH + '\n'
    if post_migration_epoch == RECONCILIATION_EPOCH:
        assert result.returncode == 0, result.stderr
        assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    else:
        assert result.returncode != 0
        assert 'up -d --no-deps hms-api' not in log


def test_043_post_commit_failure_never_restarts_042_or_restores_database(tmp_path):
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    add_current_migrations(live, TEMPLATES_EPOCH)
    candidate = tmp_path / 'candidate'
    add_current_migrations(candidate, RECONCILIATION_EPOCH)
    with tarfile.open(archive, 'w:gz') as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)
    docker = tmp_path / 'bin/docker'
    code = docker.read_text()
    old_write = "write_text('202611040034')"
    assert code.count(old_write) == 1
    docker.write_text(code.replace(old_write, f"write_text('{RECONCILIATION_EPOCH}')"))
    env.update(PROBE_OUTPUT=TEMPLATES_EPOCH, FAIL_STAGE='migrate', ADVANCE_SCHEMA='1')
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
