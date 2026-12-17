"""Isolated process checks for the roster draft supersession deployment fence."""

import pytest

from test_current_workflow_schema_compatibility import (
    PREDECESSORS,
    RECONCILIATION_EPOCH,
    add_current_migrations,
)
from test_laboratory_catalog_schema_compatibility import shell
from test_laboratory_ordered_definition_schema_compatibility import snapshot_release_pair
from test_roster_price_transfer_schema_compatibility import (
    BREAKING_MIGRATIONS,
    EXCEPTIONS_EPOCH,
    add_migrations,
    release,
)
from test_schema_compatibility_deploy import (
    assert_failed_upgrade_stays_stopped, calls, deploy, environment,
)


PREREQUISITE_MIGRATION = '202612100056_laboratory_order_clinical_notes.sql'
SUPERSESSION_EPOCH = '202612100057'
SUPERSESSION_MIGRATION = '202612100057_department_roster_draft_supersession.sql'


def add_supersession(root):
    migrations = root / 'backend-rs/migrations'
    for migration in (PREREQUISITE_MIGRATION, SUPERSESSION_MIGRATION):
        (migrations / migration).write_text('-- fixture only\n')
    (root / 'ops/compose-v2/runtime-schema-epoch').write_text(SUPERSESSION_EPOCH + '\n')


@pytest.mark.parametrize('missing', [BREAKING_MIGRATIONS[-1], PREREQUISITE_MIGRATION, SUPERSESSION_MIGRATION])
def test_057_refuses_a_candidate_with_a_missing_exact_migration(tmp_path, missing):
    release(tmp_path, EXCEPTIONS_EPOCH)
    add_supersession(tmp_path)
    (tmp_path / 'backend-rs/migrations' / missing).unlink()
    # A different file with the same numeric prefix does not satisfy the dependency.
    (tmp_path / 'backend-rs/migrations' / f'{missing[:12]}_unrelated.sql').write_text('-- synthetic substitute\n')
    result = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert result.returncode != 0
    assert result.stdout == ''
    assert 'Candidate release is missing its required' in result.stderr


def test_056_alone_stays_at_055_and_old_declaration_cannot_start_057(tmp_path):
    release(tmp_path, EXCEPTIONS_EPOCH)
    (tmp_path / 'backend-rs/migrations' / PREREQUISITE_MIGRATION).write_text('-- fixture only\n')
    additive = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert additive.returncode == 0
    assert additive.stdout.strip() == EXCEPTIONS_EPOCH
    (tmp_path / 'backend-rs/migrations' / SUPERSESSION_MIGRATION).write_text('-- fixture only\n')
    candidate = shell(tmp_path, 'hms_candidate_breaking_epoch "$1"')
    assert candidate.returncode == 0
    assert candidate.stdout.strip() == SUPERSESSION_EPOCH
    denied = shell(tmp_path, f'hms_require_runtime_compatible "$1" {SUPERSESSION_EPOCH}')
    assert denied.returncode != 0
    assert 'Runtime is incompatible with the committed database schema' in denied.stderr


@pytest.mark.parametrize('reported_epoch', [SUPERSESSION_EPOCH, EXCEPTIONS_EPOCH])
def test_057_drains_055_writers_and_requires_exact_post_migration_proof(tmp_path, reported_epoch):
    root = tmp_path / 'release'
    release(root, EXCEPTIONS_EPOCH)
    add_supersession(root)
    env = environment(tmp_path, target_epoch=SUPERSESSION_EPOCH)
    env.update(PROBE_OUTPUT=EXCEPTIONS_EPOCH, ADVANCE_SCHEMA='1', ROLLBACK_PROBE_OUTPUT=reported_epoch)
    result = deploy(root, env)
    log = calls(tmp_path)
    assert log.index('stop --timeout 60 hms-api hms-worker') < log.index('run --rm hms-migrator\n')
    assert (root / '.hms-schema-compatibility.local').read_text() == SUPERSESSION_EPOCH + '\n'
    if reported_epoch == SUPERSESSION_EPOCH:
        assert result.returncode == 0, result.stderr
        assert log.index('run --rm hms-migrator\n') < log.rindex('hms-migrator schema-compatibility') < log.index('up -d --no-deps hms-api')
    else:
        assert result.returncode != 0
        assert 'up -d --no-deps hms-api' not in log


def test_057_post_commit_failure_keeps_055_writers_stopped(tmp_path):
    live, candidate = snapshot_release_pair(tmp_path)
    for migration in PREDECESSORS:
        (live / 'backend-rs/migrations' / migration).write_text('-- fixture only\n')
    for tree in (live, candidate):
        add_current_migrations(tree, RECONCILIATION_EPOCH)
        add_migrations(tree, EXCEPTIONS_EPOCH)
    add_supersession(candidate)
    assert_failed_upgrade_stays_stopped(live, candidate, SUPERSESSION_EPOCH)
