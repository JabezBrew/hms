"""Synthetic deployment checks for the migration sequence from 061 onward."""

import re

import pytest

from test_current_workflow_schema_compatibility import RECONCILIATION_EPOCH, add_current_migrations
from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import PREDECESSORS
from test_medical_discharge_summary_schema_compatibility import SUMMARY_MIGRATION, add_summary
from test_roster_price_transfer_schema_compatibility import EXCEPTIONS_EPOCH, add_migrations, release
from test_schema_compatibility_deploy import (
    REPO, assert_failed_upgrade_stays_stopped, calls, deploy, environment, release_pair,
)


MIGRATIONS = [
    '202612100061_published_team_roster_amendments.sql',
    '202612100062_admission_primary_teams.sql',
    '202612100063_laboratory_catalog_values.sql',
    '202612100064_insurance_record_lifecycle.sql',
    '202612100065_audit_exports.sql',
    '202612100066_appointment_series_schedules.sql',
    '202612100067_laboratory_order_panel_provenance.sql',
    '202612100068_inventory_partial_purchase_deliveries.sql',
    '202612100069_billing_catalog_metadata.sql',
    '202612100070_patient_contact_details.sql',
    '202612100071_audit_export_expiry_cleanup.sql',
    '202612100072_patient_consent_commands.sql',
    '202612100073_configured_chart_discontinuation_reason.sql',
    '202612100074_payment_command_identity.sql',
    '202612100075_discharge_cancellation_evidence.sql',
    '202612100076_referral_destinations.sql',
    '202612110077_discharge_billing_review.sql',
    '202612160078_realtime_projection_notifications.sql',
    '202612170081_reconciliation_witness.sql',
    '202612170082_service_write_guards.sql',
    '202612170083_staff_service_assignments.sql',
    '202612210084_chronicle_access_policy.sql',
    '202612210085_observation_rounds.sql',
    '202612210086_monitoring.sql',
    '202612210087_staff_workspace_role.sql',
]
LATEST_MIGRATION = MIGRATIONS[-1]
LATEST_EPOCH = LATEST_MIGRATION[:12]
PREVIOUS_EPOCH = MIGRATIONS[-2][:12]


def add_checkpoint_migrations(root, through):
    add_summary(root)
    if through == SUMMARY_MIGRATION:
        return
    through_index = MIGRATIONS.index(through)
    for migration in MIGRATIONS[:through_index + 1]:
        (root / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(through[:12] + '\n')


@pytest.mark.parametrize('migration, prior_migration', zip(MIGRATIONS, [SUMMARY_MIGRATION, *MIGRATIONS[:-1]]))
def test_each_release_fences_the_predecessor(tmp_path, migration, prior_migration):
    epoch = migration[:12]
    predecessor = prior_migration[:12]
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_checkpoint_migrations(tmp_path, migration)

    ready = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {epoch}')
    assert ready.returncode == 0, ready.stderr
    old_database = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {predecessor}')
    assert old_database.returncode != 0
    assert 'Database has not reached the required runtime schema' in old_database.stderr

    (tmp_path / 'ops/compose-v2/runtime-schema-epoch').write_text(predecessor + '\n')
    candidate = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert candidate.returncode == 0, candidate.stderr
    assert candidate.stdout == epoch + '\n'
    old_runtime = shell(tmp_path, f'hms_require_runtime_compatible "$1" {epoch}')
    assert old_runtime.returncode != 0
    assert 'Runtime is incompatible with the committed database schema' in old_runtime.stderr


@pytest.mark.parametrize('migration', [SUMMARY_MIGRATION, *MIGRATIONS])
def test_candidate_rejects_inexact_migration_filenames(tmp_path, migration):
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_checkpoint_migrations(tmp_path, LATEST_MIGRATION)
    path = tmp_path / 'backend-rs/migrations' / migration
    path.rename(path.with_name(migration[:12] + '_unrelated.sql'))

    candidate = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert candidate.returncode != 0
    assert candidate.stdout == ''
    assert 'Candidate release is missing its required' in candidate.stderr


def test_checkout_runtime_declaration_matches_the_migration_fence():
    backend = (REPO / 'backend-rs/crates/hms-db/src/schema_compatibility.rs').read_text()
    constants = dict(re.findall(r'pub const (\w+): i64 = (\w+);', backend))
    required = constants['REQUIRED_RUNTIME_SCHEMA_EPOCH']
    assert constants.get(required, required) == LATEST_EPOCH
    registered = {value for name, value in constants.items() if name.endswith('_BREAKING_EPOCH')}
    accepted = shell(REPO, """
        for path in "$1"/backend-rs/migrations/*.sql; do
            filename=${path##*/}
            epoch=${filename%%_*}
            if hms_validate_database_epoch "$epoch" 2>/dev/null; then
                echo "$epoch"
            fi
        done
    """)
    assert accepted.returncode == 0, accepted.stderr
    assert set(accepted.stdout.splitlines()) == registered

    declared = shell(REPO, 'hms_runtime_schema_epoch "$1"')
    assert declared.returncode == 0, declared.stderr
    candidate = shell(REPO, 'hms_candidate_breaking_epoch "$1"')
    assert candidate.returncode == 0, candidate.stderr
    assert declared.stdout == candidate.stdout == LATEST_EPOCH + '\n'


def test_unregistered_epoch_is_rejected_by_both_readers(tmp_path):
    release(tmp_path, EXCEPTIONS_EPOCH)
    unknown = str(int(LATEST_EPOCH) + 1)
    (tmp_path / 'ops/compose-v2/runtime-schema-epoch').write_text(unknown + '\n')
    assert shell(tmp_path, 'hms_runtime_schema_epoch "$1"').returncode != 0
    assert shell(tmp_path, f'hms_validate_database_epoch {unknown}').returncode != 0


@pytest.mark.parametrize('runtime, database', [
    (LATEST_MIGRATION, PREVIOUS_EPOCH),
    (MIGRATIONS[-2], LATEST_EPOCH),
])
def test_skip_migrations_rejects_either_side_of_the_current_fence(tmp_path, runtime, database):
    root = tmp_path / 'release'
    release(root, EXCEPTIONS_EPOCH)
    add_checkpoint_migrations(root, runtime)
    env = environment(tmp_path)
    env.update(PROBE_OUTPUT=database, HMS_ROLLBACK_SKIP_MIGRATIONS_ALLOWED='true')

    result = deploy(root, env, '--skip-migrations')
    log = calls(tmp_path)
    assert result.returncode != 0
    assert 'hms-migrator schema-compatibility' in log
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log
    assert 'up -d --no-deps hms-api' not in log


def test_deploy_with_stale_runtime_declaration_preserves_running_writers(tmp_path):
    root = tmp_path / 'release'
    release(root, EXCEPTIONS_EPOCH)
    add_checkpoint_migrations(root, LATEST_MIGRATION)
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(PREVIOUS_EPOCH + '\n')

    result = deploy(root, environment(tmp_path))
    log = calls(tmp_path)
    assert result.returncode != 0
    assert 'Runtime is incompatible with the committed database schema' in result.stderr
    assert 'stop --timeout' not in log
    assert 'run --rm hms-migrator\n' not in log


@pytest.mark.parametrize('initial_epoch, reported_epoch', [
    (PREVIOUS_EPOCH, LATEST_EPOCH),
    (PREVIOUS_EPOCH, PREVIOUS_EPOCH),
    # Upgrade the committed witness schema directly and refuse a partial service upgrade.
    ('202612170081', LATEST_EPOCH),
    ('202612170081', '202612170082'),
    ('202612170081', '202612170083'),
    ('202612210085', LATEST_EPOCH),
    ('202612210085', '202612210086'),
])
def test_deploy_drains_writers_and_checks_committed_epoch_before_restart(tmp_path, initial_epoch, reported_epoch):
    root = tmp_path / 'release'
    release(root, EXCEPTIONS_EPOCH)
    add_checkpoint_migrations(root, LATEST_MIGRATION)
    env = environment(tmp_path, target_epoch=LATEST_EPOCH)
    env.update(PROBE_OUTPUT=initial_epoch, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=reported_epoch)

    result = deploy(root, env)
    log = calls(tmp_path)
    migration = log.index('run --rm hms-migrator\n')
    stop_writers = log.index('stop --timeout 60 hms-api hms-worker')
    verify_drain = log.index('ps --status running -q hms-api hms-worker')
    assert stop_writers < verify_drain < migration
    assert (root / '.hms-schema-compatibility.local').read_text() == LATEST_EPOCH + '\n'
    if reported_epoch == LATEST_EPOCH:
        assert result.returncode == 0, result.stderr
        assert migration < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    else:
        assert result.returncode != 0
        assert 'up -d --no-deps hms-api' not in log


@pytest.mark.parametrize('prior_migration, committed_epoch', [
    (SUMMARY_MIGRATION, '202612100063'),
    ('202612210085_observation_rounds.sql', '202612210086'),
    (MIGRATIONS[-2], LATEST_EPOCH),
])
def test_failed_upgrade_after_migration_keeps_previous_writers_stopped(tmp_path, prior_migration, committed_epoch):
    old_epoch = prior_migration[:12]
    live, candidate = release_pair(tmp_path, old_epoch=old_epoch)
    for tree, through in ((live, prior_migration), (candidate, LATEST_MIGRATION)):
        for migration in PREDECESSORS:
            (tree / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
        add_current_migrations(tree, RECONCILIATION_EPOCH)
        add_migrations(tree, EXCEPTIONS_EPOCH)
        add_checkpoint_migrations(tree, through)
    assert_failed_upgrade_stays_stopped(live, candidate, committed_epoch)
