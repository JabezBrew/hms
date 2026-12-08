"""Measure hospital-weighted reads, clinical writes, jobs, and notification connections."""

import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path

from environment import environment
from system_benchmark import Client, mix, mix_cases, summarize
from system_fixture import ARMS, assign_chronicle_case, pharmacy_queue, prepare
from system_routes import preflight
from system_services import jobs, realtime, start_workers
from system_surfaces import native
from system_writes import run_writes

# Role frequencies are those of k6-rust-v2-realistic.js. The domain mapping
# schedules one selected read per role draw and uses one authorized user per arm.
# These are experimental weights, not production traffic telemetry.
ROLE_GROUPS = (
    (35, ("Nursing", "Ward", "Admissions")),
    (25, ("Chronicle", "Clinical", "Encounters", "Referrals")),
    (15, ("Patients", "Visits", "Scheduling", "Triage")),
    (8, ("Laboratory",)),
    (7, ("Pharmacy",)),
    (7, ("Billing", "Insurance")),
    (3, ("Dashboard", "Staff", "Organization")),
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--section",
        nargs="+",
        choices=["load", "writes", "workers", "realtime", "surfaces"],
        default=["load", "writes", "workers", "realtime", "surfaces"],
    )
    parser.add_argument("--only-writes", nargs="+")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("choose a new output path")
    result = {"floor_gib": float(os.environ["HMS_TRIAL_MIN_FREE_GIB"]), "cleanup_verified": False}

    def save():
        tmp = args.output.with_suffix(".partial")
        tmp.write_text(json.dumps(result, indent=2) + "\n")
        os.replace(tmp, args.output)

    with environment(ARMS) as ctx, ExitStack() as cleanup:
        fixtures = prepare(ctx)
        assign_chronicle_case(ctx, fixtures)
        clients = {arm: Client(ctx, arm, f) for arm, f in fixtures.items()}
        for client in clients.values():
            cleanup.callback(client.close)
        if "load" in args.section:
            pharmacy_queue(ctx, fixtures)
            info, ready = preflight(ctx, fixtures)
            result["preflight"] = info
            groups = mix_cases(info, ready)
            result["supplemental_isolated"] = {}
            for case in ready.values():
                if case.domain == "Chronicle" or case.name.startswith(
                    "nursing/fluid-balance/summary"
                ):
                    rows = {a: [] for a in clients}
                    for i in range(3):
                        for a in list(clients)[:: 1 if i % 2 == 0 else -1]:
                            clients[a].read(case)
                            rows[a].append(summarize([clients[a].read(case) for _ in range(100)]))
                    result["supplemental_isolated"][case.name] = rows
                    save()
            weighted = {}
            for i, (weight, domains) in enumerate(ROLE_GROUPS):
                cases = [c for domain in domains for c in groups.get(domain, [])]
                if domains == ("Pharmacy",):
                    cases += [ready["patients/{patient}/clinical/prescriptions"]]
                if not cases:
                    raise RuntimeError("Role mix missing a populated domain")
                for slot in range(weight):
                    weighted[f"{i}-{slot}"] = cases
            result["role_workflows"] = {
                str(i): {"weight": v[0], "cases": [c.name for c in weighted[f"{i}-0"]]}
                for i, v in enumerate(ROLE_GROUPS)
            }
            result["weighted_mix"] = {a: [] for a in clients}
            for rep in range(3):
                for arm in list(clients)[:: 1 if rep % 2 == 0 else -1]:
                    for rate in (60, 150):
                        row = mix(clients[arm], weighted, rate, 8, rep + 20)
                        result["weighted_mix"][arm].append(row)
                        print(
                            "Hospital mix",
                            arm,
                            rate,
                            row["goodput_rps"],
                            row["scheduled_p99_ms"],
                            row["status"],
                            flush=True,
                        )
                        save()
            result["capacity"] = {a: [] for a in clients}
            for arm in clients:
                for rate in (100, 150, 200, 250, 400, 650, 1000, 1500, 2200, 3200):
                    row = mix(clients[arm], weighted, rate, 8, 50)
                    result["capacity"][arm].append(row)
                    good = (
                        row["status"] == {"200": row["attempts"]}
                        and row["goodput_rps"] >= rate * 0.95
                        and row["scheduled_p99_ms"] < 200
                    )
                    print(
                        "Capacity",
                        arm,
                        rate,
                        row["goodput_rps"],
                        row["scheduled_p99_ms"],
                        good,
                        flush=True,
                    )
                    save()
                    if not good:
                        break
        if "surfaces" in args.section:
            result["additional_native_reads"] = native(ctx, clients, fixtures)
            save()
        if "writes" in args.section or "workers" in args.section:
            start_workers(ctx)
        if "writes" in args.section:
            result["writes"] = run_writes(ctx, fixtures, clients, args.only_writes)
            save()
        if "workers" in args.section:
            result["workers"] = jobs(ctx, fixtures)
            save()
        if "realtime" in args.section:
            result["realtime"] = realtime(ctx, clients)
            save()
    result["cleanup_verified"] = True
    save()


if __name__ == "__main__":
    main()
