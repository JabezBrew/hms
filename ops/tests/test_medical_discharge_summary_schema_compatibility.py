"""Isolated deployment process checks for breaking discharge-summary clearance."""

import tarfile

import pytest

from test_cash_specimen_schema_compatibility import REJECTIONS_EPOCH, REJECTIONS_MIGRATION, add_healthcare_workflow_migrations
from test_current_workflow_schema_compatibility import RECONCILIATION_EPOCH, add_current_migrations
from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import PREDECESSORS, snapshot_archive_fixture
from test_roster_price_transfer_schema_compatibility import EXCEPTIONS_EPOCH, add_migrations, release
from test_schema_compatibility_deploy import calls, environment, install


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
    live, archive, installer, env = snapshot_archive_fixture(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    candidate = tmp_path / 'candidate'
    for tree in (live, candidate):
        add_current_migrations(tree, RECONCILIATION_EPOCH)
        add_migrations(tree, EXCEPTIONS_EPOCH)
    add_healthcare_workflow_migrations(live, REJECTIONS_EPOCH)
    add_summary(candidate)
    with tarfile.open(archive, 'w:gz') as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)
    docker = tmp_path / 'bin/docker'
    code = docker.read_text()
    old_write = "write_text('202611040034')"
    assert code.count(old_write) == 1
    docker.write_text(code.replace(old_write, f"write_text('{SUMMARY_EPOCH}')"))
    env.update(PROBE_OUTPUT=REJECTIONS_EPOCH, FAIL_STAGE='migrate', ADVANCE_SCHEMA='1')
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
