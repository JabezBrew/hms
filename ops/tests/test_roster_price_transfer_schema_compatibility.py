"""Isolated process checks for the 053–055 deployment fence."""

import tarfile

import pytest

from test_current_workflow_schema_compatibility import (
    MIGRATION_SEQUENCE,
    PREDECESSORS,
    RECONCILIATION_EPOCH,
    add_current_migrations,
    current_release,
)
from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import snapshot_archive_fixture
from test_schema_compatibility_deploy import calls, deploy, environment, install


ROSTER_EPOCH = '202612100053'
PRICE_EPOCH = '202612100054'
EXCEPTIONS_EPOCH = '202612100055'
WORKFLOW_MIGRATIONS = [
    '202612100044_triage_clinic_handoffs.sql',
    '202612100045_cash_session_reviews.sql',
    '202612100046_referral_schedule_commands.sql',
    '202612100047_pharmacy_fulfillment_issue_lots.sql',
    '202612100048_standing_stock_scheduler.sql',
    '202612100049_laboratory_panel_membership.sql',
    '202612100050_discharge_prescription_supply.sql',
    '202612100051_inventory_procurement_receiving.sql',
    '202612100052_laboratory_panel_definitions.sql',
]
BREAKING_MIGRATIONS = [
    '202612100053_department_roster_teams.sql',
    '202612100054_effective_service_price_versions.sql',
    '202612100055_stock_transfer_exceptions.sql',
]


def add_migrations(root, epoch):
    for migration in [*WORKFLOW_MIGRATIONS, *BREAKING_MIGRATIONS]:
        if migration[:12] <= epoch:
            (root / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(epoch + '\n')


def release(root, epoch):
    current_release(root, RECONCILIATION_EPOCH)
    add_migrations(root, epoch)


@pytest.mark.parametrize('epoch, previous', [
    (ROSTER_EPOCH, RECONCILIATION_EPOCH),
    (PRICE_EPOCH, ROSTER_EPOCH),
    (EXCEPTIONS_EPOCH, PRICE_EPOCH),
])
def test_exact_epoch_controls_startup_and_excludes_the_predecessor(tmp_path, epoch, previous):
    release(tmp_path, epoch)
    result = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {epoch}')
    assert result.returncode == 0, result.stderr
    old_database = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {previous}')
    assert 'Database has not reached the required runtime schema' in old_database.stderr
    (tmp_path / 'ops/compose-v2/runtime-schema-epoch').write_text(previous + '\n')
    candidate = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert candidate.stdout.strip() == epoch
    refused = shell(tmp_path, f'hms_require_runtime_compatible "$1" {epoch}')
    assert 'Runtime is incompatible with the committed database schema' in refused.stderr


@pytest.mark.parametrize('migration', [MIGRATION_SEQUENCE[-1], *WORKFLOW_MIGRATIONS, *BREAKING_MIGRATIONS])
def test_055_refuses_missing_migrations_in_its_prerequisite_chain(tmp_path, migration):
    release(tmp_path, EXCEPTIONS_EPOCH)
    (tmp_path / 'backend-rs/migrations' / migration).unlink()
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'Candidate release is missing its required' in result.stderr


@pytest.mark.parametrize('migration', BREAKING_MIGRATIONS)
def test_declared_epoch_cannot_substitute_for_its_migration(tmp_path, migration):
    release(tmp_path, migration[:12])
    (tmp_path / 'backend-rs/migrations' / migration).unlink()
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''


@pytest.mark.parametrize('reported_epoch', [EXCEPTIONS_EPOCH, PRICE_EPOCH])
def test_055_replaces_drained_writers_only_after_exact_post_migration_proof(tmp_path, reported_epoch):
    root = tmp_path / 'release'
    release(root, EXCEPTIONS_EPOCH)
    env = environment(tmp_path, target_epoch=EXCEPTIONS_EPOCH)
    env.update(PROBE_OUTPUT=PRICE_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=reported_epoch)
    result = deploy(root, env)
    log = calls(tmp_path)
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('run --rm hms-migrator\n')
    assert (root / '.hms-schema-compatibility.local').read_text() == EXCEPTIONS_EPOCH + '\n'
    if reported_epoch == EXCEPTIONS_EPOCH:
        assert result.returncode == 0, result.stderr
        assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    else:
        assert result.returncode != 0
        assert 'up -d --no-deps hms-api' not in log


def test_055_post_commit_failure_keeps_previous_runtime_stopped(tmp_path):
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    add_current_migrations(live, RECONCILIATION_EPOCH)
    add_migrations(live, PRICE_EPOCH)
    candidate = tmp_path / 'candidate'
    add_current_migrations(candidate, RECONCILIATION_EPOCH)
    add_migrations(candidate, EXCEPTIONS_EPOCH)
    with tarfile.open(archive, 'w:gz') as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)
    docker = tmp_path / 'bin/docker'
    code = docker.read_text()
    old_write = "write_text('202611040034')"
    assert code.count(old_write) == 1
    docker.write_text(code.replace(old_write, f"write_text('{EXCEPTIONS_EPOCH}')"))
    env.update(PROBE_OUTPUT=PRICE_EPOCH, FAIL_STAGE='migrate', ADVANCE_SCHEMA='1')
    result = install(live, archive, installer, env)
    assert result.returncode != 0
    log = calls(tmp_path)
    assert 'run --rm hms-migrator\n' in log
    assert 'old-runtime-started' not in log
    assert 'up -d --no-deps hms-api' not in log
    assert 'pg_restore' not in log
    assert (live / 'identity.txt').read_text() == 'candidate'
    assert len(list(tmp_path.glob('hms.pre-deploy-*'))) == 1
