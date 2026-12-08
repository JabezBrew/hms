"""Review and exercise trial-only migrations against disposable copies of both schemas."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from importlib import import_module
import json
from pathlib import Path
import time

from compare import reference
from environment import environment


DJANGO_MIGRATION = """
import sys, django
django.setup()
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
namespace = {}
exec(compile(sys.stdin.read(), '<trial-migration>', 'exec'), namespace)
migration = namespace['Migration']('trial_' + sys.argv[1], 'laboratory')
executor = MigrationExecutor(connection)
state = executor.loader.project_state()
if sys.argv[2] == 'apply':
    executor.apply_migration(state, migration)
else:
    executor.unapply_migration(state, migration)
"""


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def cases(name, task):
    table, facilities, foreign, original = (
        ("lab_tests", "facilities", "TRIAL2", "TRIAL-TEST") if name == "rust"
        else ("laboratory_labtestcatalog", "core_facility", "TRIALF", "TRIAL")
    )
    original_row = (f" FROM {table} t WHERE t.code='{original}' AND t.facility_id="
                    f"(SELECT id FROM {facilities} WHERE code='TRIAL')")

    def new_row(code, display_name, facility="TRIAL"):
        return (f"INSERT INTO {table} SELECT (jsonb_populate_record(NULL::{table}, to_jsonb(t) || "
                f"jsonb_build_object('id', gen_random_uuid(), 'code', {literal(code)}, 'name', {literal(display_name)},"
                f"'facility_id', (SELECT id FROM {facilities} WHERE code='{facility}')))).*" + original_row + ";")

    if task == "name":
        statements = []
        for value, allowed in [("", False), (" ", False), ("\t\r\n ", False), ("Normal", True),
                               (" A B ", True), ("Épreuve", True)]:
            insert = new_row("PAIRNAME", value)
            update = f"UPDATE {table} t SET name={literal(value)} WHERE t.id=(SELECT id" + original_row + ");"
            statements.extend([(insert, allowed), (update, allowed)])
        return "23514", statements

    initial = new_row("PAIRX", "First")
    statements = [(initial + new_row(code, "Second", facility), allowed) for code, facility, allowed in [
        ("pairx", "TRIAL", False), ("  PairX ", "TRIAL", False), ("PAIRX", "TRIAL", False),
        ("PAIRX", foreign, True), ("pairx", foreign, True), ("PAIR X", "TRIAL", True),
        ("PAIRXY", "TRIAL", True),
    ]]
    for updated, allowed in [("pairx", False), (" PAIRX ", False), ("PAIRZ", True)]:
        statements.append((initial + new_row("PAIRY", "Second") +
                           f"UPDATE {table} SET code={literal(updated)} WHERE code='PAIRY';", allowed))
    return "23505", statements


def assert_cases(ctx, arm, task, active):
    code, examples = cases(arm, task)
    # Example zero demonstrates the requested difference before application and after rollback.
    if not active:
        examples = [(examples[0][0], True)]
    blocks = []
    for index, (statement, allowed) in enumerate(examples):
        # Each example runs in its own subtransaction. The private success code
        # undoes all writes even for accepted cases so they cannot affect another case.
        end = "RAISE SQLSTATE 'P9001';" if allowed else f"RAISE EXCEPTION 'case {index} unexpectedly accepted';"
        when_rejected = f"RAISE EXCEPTION 'case {index} unexpectedly rejected';" if allowed else "NULL;"
        blocks.append(f"BEGIN {statement} {end} EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; "
                      f"WHEN SQLSTATE '{code}' THEN {when_rejected} END;")
    ctx.sql(arm, "DO $$ BEGIN " + "\n".join(blocks) + " END $$;")
    return len(examples)


def apply_change(ctx, arm, task, source, direction):
    if arm == "django":
        ctx.exec(arm, ["python", "-c", DJANGO_MIGRATION, task, direction], stdin=source)
    else:
        up, down = source.split("-- rollback")
        ctx.sql(arm, "BEGIN;\n" + (up if direction == "apply" else down) + "\nCOMMIT;")


def verify(ctx, arm, task, module, token, folder, live):
    stem = folder / f"{task}-{arm}"
    source_path = stem.with_suffix(".py" if arm == "django" else ".sql")
    if live:
        approval = stem.with_suffix(".approved")
        deadline = time.monotonic() + 600
        while not approval.exists():
            if time.monotonic() >= deadline:
                raise RuntimeError(f"Timed out waiting for {stem.name}")
            time.sleep(.1)
        start = float(stem.with_suffix(".dispatch").read_text())
    source = source_path.read_text()
    digest = hashlib.sha256(source.encode()).hexdigest()
    if live and approval.read_text().strip() != digest:
        raise ValueError("Reviewed source changed")
    began = time.monotonic()
    assert_cases(ctx, arm, task, False)
    apply_change(ctx, arm, task, source, "apply")
    checked = assert_cases(ctx, arm, task, True)
    reference(ctx, arm, module, token)
    apply_change(ctx, arm, task, source, "reverse")
    assert_cases(ctx, arm, task, False)
    reference(ctx, arm, module, token)
    result = {"arm": arm, "task": task, "source_sha256": digest, "active_checks": checked,
              "baseline_and_rollback": "passed", "access_and_pagination_after_apply_and_reverse": "passed",
              "verification_s": round(time.monotonic()-began, 2)}
    if live:
        result.update(submission_s=round(source_path.stat().st_mtime-start, 2),
                      reviewed_and_passing_s=round(time.time()-start, 2))
    print(arm, task, result, flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--submissions", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--live-review", action="store_true")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Select a new output path")
    mods = {arm: import_module(arm + "_read") for arm in ("rust", "django")}
    rows = []
    with environment(mods) as ctx:
        tokens = {}
        for arm, mod in mods.items():
            fixture = mod.prepare(ctx)
            ctx.start_api(arm)
            tokens[arm] = mod.login(ctx, fixture)
            reference(ctx, arm, mod, tokens[arm])
        print("Ready for migration exercises", flush=True)
        for task in ("name", "code"):
            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [pool.submit(verify, ctx, arm, task, mod, tokens[arm], args.submissions, args.live_review)
                           for arm, mod in mods.items()]
                rows.extend(f.result() for f in futures)
    args.output.write_text(json.dumps({"changes": rows, "cleanup_verified": True}, indent=2) + "\n")


if __name__ == "__main__":
    main()
