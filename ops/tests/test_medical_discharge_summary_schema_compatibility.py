"""Isolated deployment process checks for breaking discharge-summary clearance."""

import pytest

from test_cash_specimen_schema_compatibility import REJECTIONS_EPOCH, REJECTIONS_MIGRATION, add_healthcare_workflow_migrations
from test_current_workflow_schema_compatibility import RECONCILIATION_EPOCH, add_current_migrations
from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import PREDECESSORS, snapshot_release_pair
from test_roster_price_transfer_schema_compatibility import EXCEPTIONS_EPOCH, add_migrations, release
from test_schema_compatibility_deploy import assert_failed_upgrade_stays_stopped


SUMMARY_EPOCH = '202612100060'
SUMMARY_MIGRATION = '202612100060_medical_discharge_summary_submissions.sql'


def add_summary(root):
    add_healthcare_workflow_migrations(root, REJECTIONS_EPOCH)
    (root / 'backend-rs/migrations' / SUMMARY_MIGRATION).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(SUMMARY_EPOCH + '\n')


@pytest.mark.parametrize('missing', [REJECTIONS_MIGRATION, SUMMARY_MIGRATION])
def test_060_requires_its_exact_migration_and_059_predecessor(tmp_path, missing):
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_summary(tmp_path)
    (tmp_path / 'backend-rs/migrations' / missing).unlink()
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'Candidate release is missing its required' in result.stderr


def test_060_refuses_059_runtime_and_requires_exact_post_migration_proof(tmp_path):
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_summary(tmp_path)
    exact = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {SUMMARY_EPOCH}')
    assert exact.returncode == 0, exact.stderr
    old_database = shell(tmp_path, f'hms_require_candidate_schema_ready "$1" {REJECTIONS_EPOCH}')
    assert old_database.returncode != 0
    assert 'Database has not reached the required runtime schema' in old_database.stderr
    (tmp_path / 'ops/compose-v2/runtime-schema-epoch').write_text(REJECTIONS_EPOCH + '\n')
    old_runtime = shell(tmp_path, f'hms_require_runtime_compatible "$1" {SUMMARY_EPOCH}')
    assert old_runtime.returncode != 0
    assert 'Runtime is incompatible with the committed database schema' in old_runtime.stderr


def test_060_post_commit_failure_keeps_059_writers_stopped(tmp_path):
    live, candidate = snapshot_release_pair(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    for tree in (live, candidate):
        add_current_migrations(tree, RECONCILIATION_EPOCH)
        add_migrations(tree, EXCEPTIONS_EPOCH)
    add_healthcare_workflow_migrations(live, REJECTIONS_EPOCH)
    add_summary(candidate)
    assert_failed_upgrade_stays_stopped(live, candidate, SUMMARY_EPOCH)
