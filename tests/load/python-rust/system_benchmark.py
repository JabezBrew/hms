"""Profile comparable backend workflows and a repeatable domain-balanced workload."""

import argparse
import base64
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import http.client
import json
import math
import os
from pathlib import Path
import random
import subprocess
from threading import local
import time

from environment import RUST_IMAGE, DJANGO_IMAGE, ROOT, environment
from system_fixture import ARMS, REVISION, prepare, django_operations, rust_operations
import django_read
import system_login
from system_routes import preflight, signature


def percentile(data, fraction):
    return round(sorted(data)[math.ceil(len(data) * fraction) - 1], 3) if data else None


class Client:
    def __init__(self, ctx, arm, fixture):
        self.ctx, self.arm, self.actor = ctx, arm, fixture[0]
        self.token = fixture[2]
        self.threads = local()
        self.sockets = []

    def refresh(self):
        encoded = self.token.split(".")[1]
        expires = json.loads(base64.urlsafe_b64decode(encoded + "==="))["exp"]
        if expires < time.time() + 90:
            self.token = (system_login if self.arm == "rust" else django_read).login(
                self.ctx, self.actor
            )

    def close(self):
        for conn in self.sockets:
            conn.close()

    def read(self, case, arrival=None):
        if not hasattr(self.threads, "conn"):
            conn = http.client.HTTPConnection("127.0.0.1", self.ctx.ports[self.arm], timeout=12)
            self.threads.conn = conn
            self.sockets.append(conn)
        conn = self.threads.conn
        start = time.perf_counter()
        path = case.paths[self.arm]
        search = self.arm == "rust" and case.name.startswith("search/omni")
        headers = {"Authorization": "Bearer " + self.token}
        try:
            if search:
                headers["Content-Type"] = "application/json"
                conn.request("POST", path.split("?")[0], '{"q":"Synthetic","limit":20}', headers)
            else:
                conn.request("GET", path, headers=headers)
            response = conn.getresponse()
            body = response.read()
            end = time.perf_counter()
            status = str(response.status)
            if status == "200" and signature(json.loads(body)) != case.expected[self.arm]:
                status = "unexpected_content"
        except (OSError, http.client.HTTPException, ValueError, TypeError):
            conn.close()
            end = time.perf_counter()
            body = b""
            status = "incomplete"
        return (
            status,
            (end - start) * 1000,
            (end - (arrival if arrival is not None else start)) * 1000,
            len(body),
        )


def summarize(rows):
    ok = [r for r in rows if r[0] == "200"]
    return {
        "attempts": len(rows),
        "status": dict(Counter(r[0] for r in rows)),
        "p50_ms": percentile([r[1] for r in ok], 0.5),
        "p95_ms": percentile([r[1] for r in ok], 0.95),
        "p99_ms": percentile([r[1] for r in ok], 0.99),
        "scheduled_p99_ms": percentile([r[2] for r in ok], 0.99),
        "mean_bytes": round(sum(r[3] for r in ok) / len(ok)) if ok else None,
    }


def mix_cases(info, ready):
    groups = defaultdict(list)
    for key, case in ready.items():
        a, b = (info[key][arm] for arm in ARMS)
        if a["shape"] != b["shape"] or a.get("page_rows") == 0 or b.get("page_rows") == 0:
            continue
        # Exclude operations that do not represent day-to-day hospital work.
        if case.domain in ("Audit", "System") or key == "auth/mfa/status":
            continue
        groups[case.domain].append(case)
    return groups


def mix(client, groups, rate, duration, sequence):
    client.refresh()
    rng = random.Random(sequence)
    names = sorted(groups)
    work = []
    # Each domain contributes equal arrivals within a shuffled block.
    while len(work) < rate * duration:
        rng.shuffle(names)
        work.extend(rng.choice(groups[n]) for n in names)
    work = work[: rate * duration]
    ctx, arm = client.ctx, client.arm
    with ThreadPoolExecutor(max_workers=12) as pool:
        sql0 = ctx.sql_usage(arm)
        cpu0, mem0 = ctx.usage(arm)
        start = time.perf_counter()
        futures = []
        for i, case in enumerate(work):
            due = start + i / rate
            delay = due - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            futures.append(pool.submit(client.read, case, due))
        rows = [f.result() for f in futures]
        elapsed = time.perf_counter() - start
    cpu1, mem1 = ctx.usage(arm)
    sql1 = ctx.sql_usage(arm)
    report = summarize(rows)
    count = len(rows)
    report.update(
        rate=rate,
        seconds=duration,
        round=sequence,
        goodput_rps=round(report["status"].get("200", 0) / elapsed, 2),
        cpu_ms_per_attempt=round((cpu1 - cpu0) / 1000 / count, 3),
        sql_calls_per_attempt=round((sql1[0] - sql0[0]) / count, 2),
        sql_ms_per_attempt=round((sql1[1] - sql0[1]) / count, 3),
        endpoints_max_memory_mib=round(max(mem0, mem1) / 2**20, 1),
    )
    return report


def run(args):
    report = {
        "release": REVISION,
        "django_source_tree": subprocess.check_output(
            ["git", "rev-parse", "HEAD:backend"], cwd=ROOT, text=True
        ).strip(),
        "floor_gib": float(os.environ["HMS_TRIAL_MIN_FREE_GIB"]),
        "cleanup_verified": False,
    }

    def save():
        temp = args.output.with_suffix(".partial")
        temp.write_text(json.dumps(report, indent=2) + "\n")
        os.replace(temp, args.output)

    with environment(ARMS) as ctx, ExitStack() as cleanup:
        fixtures = prepare(ctx)
        report["inventory"] = {"rust": rust_operations(), "django": django_operations(ctx)}
        report["images"] = {
            a: ctx.command(["docker", "image", "inspect", img, "--format", "{{.Id}}"])
            for a, img in (("rust", RUST_IMAGE), ("django", DJANGO_IMAGE))
        }
        report["postgres_version"] = ctx.sql("db", "SHOW server_version")
        info, ready = preflight(ctx, fixtures)
        report["cases"] = info
        save()
        print("Paired successful preflights", len(ready), "of", len(info), flush=True)
        clients = {a: Client(ctx, a, fixtures[a]) for a in ARMS}
        for client in clients.values():
            cleanup.callback(client.close)
        if args.phase in ("all", "reads"):
            groups = mix_cases(info, ready)
            report["mixed_domains"] = {n: [c.name for c in cases] for n, cases in groups.items()}
            report["mixed"] = {arm: [] for arm in ARMS}
            for i in range(3):
                for arm in list(ARMS)[:: 1 if i % 2 == 0 else -1]:
                    for rate in (60, 150):
                        row = mix(clients[arm], groups, rate, 8, i + 1)
                        report["mixed"][arm].append(row)
                        print(
                            "Mixed",
                            arm,
                            rate,
                            row["goodput_rps"],
                            row["scheduled_p99_ms"],
                            row["status"],
                            flush=True,
                        )
                        save()
            report["isolated"] = {}
            order = list(ready)
            for round_id in range(3):
                random.Random(131 + round_id).shuffle(order)
                for idx, key in enumerate(order):
                    case = ready[key]
                    for arm in list(ARMS)[:: 1 if (idx + round_id) % 2 == 0 else -1]:
                        client = clients[arm]
                        client.refresh()
                        client.read(case)
                        rows = [client.read(case) for _ in range(100)]
                        report["isolated"].setdefault(key, {}).setdefault(arm, []).append(
                            summarize(rows)
                        )
                    if idx % 15 == 0:
                        save()
                        print("Isolated round", round_id + 1, idx + 1, "of", len(order), flush=True)
                save()
        if args.phase in ("all", "writes"):
            from system_writes import run_writes

            report["writes"] = run_writes(ctx, fixtures, clients)
            save()
    report["cleanup_verified"] = True
    save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", choices=("reads", "writes", "all"), default="all")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("choose a new output path")
    run(args)
