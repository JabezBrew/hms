"""End-to-end open-loop mixed reads and writes with committed business effects."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import http.client
import json
import os
from pathlib import Path
import random
import time

from environment import environment
from system_benchmark import Client, summarize
from system_fixture import ARMS, prepare, assign_chronicle_case, add_case_lists, pharmacy_queue
from system_routes import preflight
from system_services import start_workers
from rust_read import OWNER_EMAIL, PATIENT
from system_writes import TABLES, context, request, verify_ids, run_writes


READS = [
    "auth/me",
    "patients/{patient}",
    "patients/{patient}/chronicle/timeline",
    "wards/board",
    "inventory/items",
    "billing/service-catalog",
    "clinical/note-templates",
    "laboratory/test-catalog",
]
WRITES = ["create lab order", "create referral", "issue one-line invoice"]


def mutation(client, name, fixture, number, due):
    if not hasattr(client.threads, "conn"):
        conn = http.client.HTTPConnection("127.0.0.1", client.ctx.ports[client.arm], timeout=12)
        client.threads.conn = conn
        client.sockets.append(conn)
    conn = client.threads.conn
    path, body = request(name, client.arm, fixture, number)
    start = time.perf_counter()
    identifier = None
    try:
        conn.request(
            "POST",
            path,
            json.dumps(body),
            {"Content-Type": "application/json", "Authorization": "Bearer " + client.token},
        )
        resp = conn.getresponse()
        raw = resp.read()
        end = time.perf_counter()
        value = json.loads(raw)
        status = str(resp.status)
        if resp.status in (200, 201):
            record = value.get("data", value) if isinstance(value, dict) else None
            status = "200" if isinstance(record, dict) and record else "unexpected_content"
            if status == "200":
                identifier = record.get("id")
    except (OSError, ValueError, http.client.HTTPException):
        conn.close()
        end = time.perf_counter()
        status = "incomplete"
        raw = b""
    return status, (end - start) * 1000, (end - due) * 1000, len(raw), identifier


def bench(ctx, arm, client, fixture, ready, writes, rate, rep):
    client.refresh()
    sequence = random.Random(rep)
    operations = []
    for i in range(rate * 8 // 10):
        chunk = [READS[(i * 9 + j) % len(READS)] for j in range(9)] + [writes[i % len(writes)]]
        sequence.shuffle(chunk)
        operations.extend(chunk)
    tables = [TABLES[n][0 if arm == "rust" else 1] for n in writes]

    def counts():
        statement = "SELECT " + ",".join(f"(SELECT count(*) FROM {t})" for t in tables)
        return list(map(int, ctx.sql(arm, statement).split("|")))

    before = counts()
    sql0 = ctx.sql_usage(arm)
    cpu0, mem0 = ctx.usage(arm)
    with ThreadPoolExecutor(max_workers=12) as pool:
        begin = time.perf_counter()
        futures = []
        for i, op in enumerate(operations):
            due = begin + i / rate
            delay = due - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            if op in writes:
                future = pool.submit(mutation, client, op, fixture, 100000 + rep * 10000 + i, due)
            else:
                future = pool.submit(client.read, ready[op], due)
            futures.append(future)
        rows = [f.result() for f in futures]
        seconds = time.perf_counter() - begin
    cpu1, mem1 = ctx.usage(arm)
    sql1 = ctx.sql_usage(arm)
    after = counts()
    by_type = defaultdict(list)
    for name, row in zip(operations, rows):
        by_type[name].append(row)
    expected = {name: sum(r[0] == "200" for r in by_type[name]) for name in writes}
    observed = {name: b - a for name, a, b in zip(writes, before, after)}
    totals = summarize(rows)
    totals.update(
        rate=rate,
        seconds=8,
        round=rep,
        goodput_rps=round(totals["status"].get("200", 0) / seconds, 2),
        cpu_ms_per_attempt=round((cpu1 - cpu0) / 1000 / len(rows), 3),
        memory_endpoint_max_mib=round(max(mem0, mem1) / 2**20, 1),
        sql_calls_per_attempt=round((sql1[0] - sql0[0]) / len(rows), 2),
        sql_ms_per_attempt=round((sql1[1] - sql0[1]) / len(rows), 3),
        per_operation={name: summarize(values) for name, values in by_type.items()},
        acknowledged_writes=expected,
        observed_business_rows=observed,
    )
    proven = {}
    for name, table in zip(writes, tables):
        ids = [r[4] for r in by_type[name] if r[0] == "200" and r[4]]
        proven[name] = (
            verify_ids(ctx, arm, table, ids) if len(ids) == expected[name] else observed[name]
        )
    totals["verified_write_rows"] = proven
    if proven != expected:
        raise RuntimeError("Mixed traffic write acknowledgement and committed row count differed")
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--writes", nargs="+", choices=list(TABLES), default=WRITES)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new output path")
    report = {
        "cleanup_verified": False,
        "floor_gib": float(os.environ["HMS_TRIAL_MIN_FREE_GIB"]),
        "reads": READS,
        "writes": args.writes,
        "runs": {a: [] for a in ARMS},
    }

    def save():
        tmp = args.output.with_suffix(".partial")
        tmp.write_text(json.dumps(report, indent=2) + "\n")
        os.replace(tmp, args.output)

    with environment(ARMS) as ctx, ExitStack() as cleanup:
        report["fresh_schema_seconds"] = {}
        for arm in ARMS:
            started = time.perf_counter()
            cmd = (
                [
                    "env",
                    "HMS_BOOTSTRAP_ADMIN_EMAIL=" + OWNER_EMAIL,
                    "HMS_BOOTSTRAP_ADMIN_PASSWORD=" + ctx.password,
                    "hms-migrator",
                ]
                if arm == "rust"
                else ["python", "manage.py", "migrate", "--noinput", "--verbosity", "0"]
            )
            ctx.exec(arm, cmd)
            report["fresh_schema_seconds"][arm] = round(time.perf_counter() - started, 3)
        fixtures = prepare(ctx)
        assign_chronicle_case(ctx, fixtures)
        add_case_lists(ctx)
        pharmacy_queue(ctx, fixtures)
        info, ready = preflight(ctx, fixtures)
        if any(n not in ready for n in READS):
            raise RuntimeError("One of the mixed traffic reads failed preflight")
        clients = {a: Client(ctx, a, fixtures[a]) for a in ARMS}
        write_patients = {
            "rust": PATIENT,
            "django": ctx.sql(
                "django",
                "SELECT p.id FROM users_patientprofile p "
                "JOIN users_user u ON u.id=p.user_id WHERE u.username='TRIAL-patient'",
            ),
        }
        contexts = {a: context(ctx, a, write_patients[a]) for a in ARMS}
        for c in clients.values():
            cleanup.callback(c.close)
        report["populated_case_reads"] = {}
        for key, case in ready.items():
            if not (
                case.domain in ("Admissions", "Discharge") or key == "pharmacy/dispensing-queue"
            ):
                continue
            rows = {a: [] for a in ARMS}
            for rep in range(3):
                for a in list(ARMS)[:: 1 if rep % 2 == 0 else -1]:
                    clients[a].read(case)
                    rows[a].append(summarize([clients[a].read(case) for _ in range(100)]))
            report["populated_case_reads"][key] = {"fixture": info[key], "timings": rows}
        save()
        report["restart_to_authenticated_ready_seconds"] = {a: [] for a in ARMS}
        for index in range(3):
            for arm in list(ARMS)[:: 1 if index % 2 == 0 else -1]:
                start = time.perf_counter()
                ctx.restart(arm)
                target = "/api/v2/auth/me" if arm == "rust" else "/api/users/users/me/"
                status, _ = ctx.http(arm, "GET", target, clients[arm].token)
                if status != 200:
                    raise RuntimeError("Server restart readiness failed")
                report["restart_to_authenticated_ready_seconds"][arm].append(
                    round(time.perf_counter() - start, 3)
                )
        start_workers(ctx)
        report["corrected_isolated_writes"] = run_writes(
            ctx,
            fixtures,
            clients,
            ["open outpatient encounter", "issue one-line invoice", "book appointment"],
            contexts,
        )
        save()
        # Start the mixed timer after verification of independent writes. Refresh
        # references for the now-current fixture before dispatching arrivals.
        _, ready = preflight(ctx, fixtures)
        for rep in range(3):
            for arm in list(ARMS)[:: 1 if rep % 2 == 0 else -1]:
                for rate in (60, 150):
                    row = bench(
                        ctx, arm, clients[arm], contexts[arm], ready, args.writes, rate, rep
                    )
                    report["runs"][arm].append(row)
                    print(
                        "Read/write",
                        arm,
                        rate,
                        row["goodput_rps"],
                        row["scheduled_p99_ms"],
                        row["status"],
                        flush=True,
                    )
                    save()
    report["cleanup_verified"] = True
    save()


if __name__ == "__main__":
    main()
