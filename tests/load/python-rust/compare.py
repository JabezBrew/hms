"""Compare existing Django and release Rust workflows behind the same loopback proxy."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import http.client
from importlib import import_module
import json
import math
import os
from pathlib import Path
from statistics import mean
import threading
import time
from uuid import UUID

from environment import DJANGO_IMAGE, RUST_IMAGE, environment


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def reference(ctx, name, mod, token):
    path = mod.first_path()
    denied, _ = ctx.http(name, "GET", path)
    require(denied in (401, 403), f"{name} anonymous read returned {denied}")
    collected, sampled = [], []
    while path:
        require(path.startswith("/") and not path.startswith("//") and len(collected) <= 400, "invalid pagination")
        status, body = ctx.http(name, "GET", path, token)
        require(status == 200, f"{name} list returned {status}")
        ids = mod.ids(body)
        require(len(ids) == 20, f"{name} page size differed")
        collected.extend(ids)
        if len(sampled) < 2:
            sampled.append((path, ids))
        path = mod.next_path(body)
    require(collected == [str(UUID(int=i)) for i in range(400, 0, -1)], f"{name} ordered membership differed")
    detail = mod.ORDERS.rstrip("/") + "/" + str(UUID(int=401)) + ("/" if name == "django" else "")
    foreign_status, _ = ctx.http(name, "GET", detail, token)
    require(foreign_status in (403, 404), f"{name} foreign detail control failed")
    return {"authorized_orders": len(collected), "foreign_order_visible": False, "foreign_detail_status": foreign_status,
            "anonymous_status": denied, "page_size": 20}, sampled


def percentile(data, p):
    return round(sorted(data)[math.ceil(len(data)*p/100)-1], 3)


def measure(ctx, name, mod, token, reference_pages, rate, count):
    local = threading.local()
    connections = []

    def request(i, scheduled):
        if not hasattr(local, "connection"):
            local.connection = http.client.HTTPConnection("127.0.0.1", ctx.ports[name], timeout=8)
            connections.append(local.connection)
        conn = local.connection
        path, expected = reference_pages[i % len(reference_pages)]
        started = time.perf_counter()
        try:
            conn.request("GET", path, headers={"Authorization": "Bearer " + token})
            response = conn.getresponse()
            data = response.read()
            arrived = time.perf_counter()
            result = str(response.status)
            if response.status == 200 and mod.ids(json.loads(data)) != expected:
                result = "incorrect_page"
            return result, len(data), (arrived-started)*1000, (arrived-scheduled)*1000
        except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
            conn.close()
            arrived = time.perf_counter()
            return "incomplete", 0, (arrived-started)*1000, (arrived-scheduled)*1000

    try:
        with ThreadPoolExecutor(max_workers=12) as pool:
            list(pool.map(lambda i: request(i, time.perf_counter()), range(12)))
            db_before = ctx.sql_usage(name)
            cpu_before, mem_before = ctx.usage(name)
            memory = [mem_before]
            done = threading.Event()

            def monitor():
                while not done.wait(.6):
                    memory.append(ctx.usage(name)[1])

            with ThreadPoolExecutor(max_workers=1) as sampler:
                watching = sampler.submit(monitor)
                client_cpu = time.process_time()
                start = time.perf_counter()
                try:
                    futures = []
                    for i in range(count):
                        scheduled = start + i/rate
                        pause = scheduled-time.perf_counter()
                        if pause > 0:
                            time.sleep(pause)
                        futures.append(pool.submit(request, i, scheduled))
                    rows = [f.result() for f in futures]
                    elapsed = time.perf_counter()-start
                    client_cpu = time.process_time() - client_cpu
                finally:
                    done.set()
                watching.result()
            cpu_after, mem_after = ctx.usage(name)
            db_after = ctx.sql_usage(name)
    finally:
        for conn in connections:
            conn.close()
    statuses, sizes, http_ms, scheduled_ms = zip(*rows)
    ok = statuses.count("200")
    return {"offered_rps": rate, "requests": count, "status_counts": dict(Counter(statuses)),
            "goodput_rps": round(ok/elapsed, 2), "driver_cpu_cores": round(client_cpu/elapsed, 3), "avg_body_bytes": round(mean(sizes)),
            "http_p50_ms": percentile(http_ms, 50), "http_p99_ms": percentile(http_ms, 99),
            "scheduled_p99_ms": percentile(scheduled_ms, 99),
            "cpu_ms_per_request": round((cpu_after-cpu_before)/1000/count, 3),
            "sampled_container_peak_mib": round(max(*memory, mem_after)/2**20, 1),
            "sql_calls_per_request": round((db_after[0]-db_before[0])/count, 2),
            "sql_execution_ms_per_request": round((db_after[1]-db_before[1])/count, 3)}


def cancellation(ctx, name, fixture, token):
    mod = import_module(name + "_write")
    path, payload = mod.request(fixture)
    before = mod.inspect_state(ctx, fixture)
    require(not before["cancelled"] and before["audit_count"] == 0, "write fixture already consumed")
    if name == "django":
        ctx.command(ctx.compose + ["exec", "-d", "-T", "django", "celery", "-A", "hms_backend",
                                   "worker", "--pool=solo", "-Q", "default", "--loglevel=WARNING"])
    # Read the status as an outside observer. Discard the response body; the caller
    # must reconcile the write from Postgres and a subsequent retry.
    with closing(http.client.HTTPConnection("127.0.0.1", ctx.ports[name], timeout=15)) as conn:
        conn.request("POST", path, json.dumps(payload), {"Content-Type": "application/json",
                                                        "Authorization": "Bearer " + token})
        response = conn.getresponse()
        first = response.status
        response.close()

    def settled():
        state = mod.inspect_state(ctx, fixture)
        limit = time.monotonic() + 8
        while state["cancelled"] and state["audit_count"] == 0 and time.monotonic() < limit:
            time.sleep(.4)
            state = mod.inspect_state(ctx, fixture)
        return state

    initial = settled()
    duplicate, duplicate_body = ctx.http(name, "POST", path, token, payload)
    ctx.restart(name)
    if name == "django":
        ctx.command(ctx.compose + ["exec", "-d", "-T", "django", "celery", "-A", "hms_backend",
                                   "worker", "--pool=solo", "-Q", "default", "--loglevel=WARNING"])
    retry, retry_body = ctx.http(name, "POST", path, token, payload)
    time.sleep(2)
    final = settled()
    same_change = (initial["cancelled"] and final["cancelled"] and final["reason_matches"]
                   and final["cancelled_at"] == initial["cancelled_at"])
    def confirms(body):
        value = body.get("data", body)
        if not isinstance(value, dict):
            return False
        if name == "rust":
            return value.get("id") == mod.TARGET and value.get("status") == "cancelled"
        return value.get("cancellation_reason") == mod.REASON

    replay_confirmed = all(200 <= status < 300 and confirms(body)
                           for status, body in ((duplicate, duplicate_body), (retry, retry_body)))
    return {"first_http": first, "duplicate_http": duplicate, "after_restart_http": retry,
            "persisted_once_by_cancellation_timestamp": same_change,
            "attributable_audits_after_first": initial["audit_count"], "attributable_audits_final": final["audit_count"],
            "total_cancellation_audits_final": final["audit_total"],
            "retry_bodies_confirm_cancellation": replay_confirmed,
            "final_target_audit_events_if_counted": final.get("target_audit_events"),
            "order_actor_matches": final.get("actor_matches"),
            "order_update_timestamp_changed_on_replay": (final.get("order_updated_at") != initial.get("order_updated_at")
                                                        if "order_updated_at" in final else None),
            "original_outcome_status_replayed": 200 <= first < 300 and first == duplicate == retry,
            "passed_write_criteria": bool(same_change and replay_confirmed and 200 <= first < 300 and first == duplicate == retry
                                          and final["audit_count"] == final["audit_total"] == 1)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", choices=("all", "writes", "capacity", "access"), default="all")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("select a new result path")
    mods = {name: import_module(name + "_read") for name in ("rust", "django")}
    report = {"api_cpus": 2, "api_memory_mib": 1024, "connection_limit_per_database": 8,
              "load_clients": 12, "floor_gib": float(os.environ["HMS_TRIAL_MIN_FREE_GIB"]), "preflight": {}, "measurements": [],
              "write": {}, "cleanup_verified": False}
    fixtures, tokens, refs = {}, {}, {}

    def save():
        tmp = args.output.with_suffix(".tmp")
        tmp.write_text(json.dumps(report, indent=2) + "\n")
        os.replace(tmp, args.output)

    def run(ctx, name, rate, count, phase, repeat):
        row = measure(ctx, name, mods[name], tokens[name], refs[name], rate, count)
        report["measurements"].append(dict(arm=name, phase=phase, round=repeat, **row))
        save()
        print(name, phase, repeat, rate, row["goodput_rps"], row["scheduled_p99_ms"],
              row["status_counts"], flush=True)
        return row

    with environment(mods) as ctx:
        report["images"] = {n: ctx.command(["docker", "image", "inspect", img, "--format", "{{.Id}}"])
                            for n, img in (("rust", RUST_IMAGE), ("django", DJANGO_IMAGE))}
        report["postgres_version"] = ctx.sql("db", "SHOW server_version")
        for name, mod in mods.items():
            print("Preparing", name, flush=True)
            fixtures[name] = mod.prepare(ctx)
            ctx.start_api(name)
            tokens[name] = mod.login(ctx, fixtures[name])
            report["preflight"][name], refs[name] = reference(ctx, name, mod, tokens[name])
            save()
        for repeat in range(3 if args.phase == "all" else 0):
            for name in (list(mods) if repeat % 2 == 0 else list(reversed(mods))):
                for rate in (60, 150):
                    run(ctx, name, rate, 500, "paired", repeat+1)
        for name in mods if args.phase in ("all", "capacity") else ():
            rates = (30, 60, 100, 150, 250, 400, 650, 1000)
            if args.phase == "capacity":
                rates = (300, 600, 1000, 1500, 2200, 3200) if name == "rust" else (90, 110, 125, 150)
            for rate in rates:
                count = rate * 8 if args.phase == "capacity" else 150
                row = run(ctx, name, rate, count, "capacity_" + ("hold" if args.phase == "capacity" else "probe"), 1)
                if (row["scheduled_p99_ms"] >= 300 or row["goodput_rps"] < rate*.95
                        or row["status_counts"] != {"200": count}):
                    break
        if args.phase == "access":
            from access_checks import check
            report["access"] = {name: check(ctx, name, fixtures[name], tokens[name]) for name in mods}
        else:
            for name in mods:
                report["write"][name] = cancellation(ctx, name, fixtures[name], tokens[name])
                save()
                print(name, "write checks", report["write"][name], flush=True)
    report["cleanup_verified"] = True
    save()


if __name__ == "__main__":
    main()
