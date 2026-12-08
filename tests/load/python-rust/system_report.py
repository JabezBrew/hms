"""Assemble the local report from the five independent, verified phase outputs."""

import argparse
import collections
import csv
import json
import subprocess
from pathlib import Path
import re
from statistics import median
from environment import ROOT
from system_fixture import SCHEMA

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "input_directory",
    type=Path,
    help="Directory with reads, actions, load, traffic and scale JSON files",
)
parser.add_argument(
    "output_directory",
    type=Path,
    help="New directory for the derived tables and machine-readable report",
)
args = parser.parse_args()
src = args.input_directory
out = args.output_directory
out.mkdir(exist_ok=True)
if any(
    (out / filename).exists()
    for filename in (
        "http-coverage.csv",
        "workflow-reads.csv",
        "workflow-writes.csv",
        "mixed-load.csv",
        "measurements.json",
        "rust-checkout-delta.csv",
        "domain-summary.csv",
    )
):
    parser.error("Output directory already contains published results")


def get(k):
    return json.loads((src / (k + ".json")).read_text())


reads_phase, role_phase, services_phase, traffic_phase, scale = (
    get(k) for k in ("reads", "load", "actions", "traffic", "scale")
)
if not all(
    q["cleanup_verified"] and q["floor_gib"] >= 70
    for q in (reads_phase, role_phase, services_phase, traffic_phase, scale)
):
    raise ValueError("Every phase must finish with verified cleanup and adequate storage headroom")


def norm(path):
    return re.sub(r"\{[^}]*\}", "{}", path.split("?")[0].rstrip("/"))


inventory = reads_phase["inventory"]
checkout = json.loads((ROOT / SCHEMA).read_text())
checkout_routes = {
    method.upper() + " " + path
    for path, methods in checkout["paths"].items()
    for method in methods
    if method in ("get", "post", "put", "patch", "delete")
}
cases = dict(reads_phase["cases"])
timings = dict(reads_phase["isolated"])
for key, v in role_phase["supplemental_isolated"].items():
    timings[key] = v
    cases[key] = role_phase["preflight"][key]
for key, v in traffic_phase.get("populated_case_reads", {}).items():
    timings[key] = v["timings"]
    cases[key] = v["fixture"]
for key, v in scale.get("matched_case_reads", {}).items():
    timings[key] = v["timings"]
    cases[key] = v["fixture"]
writes = {**services_phase["writes"], **traffic_phase["corrected_isolated_writes"]}
write_lookup = {
    "register patient": ("POST /api/v2/patients", "POST /api/patients/register/"),
    "open outpatient encounter": ("POST /api/v2/encounters", "POST /api/encounters/"),
    "create clinic": ("POST /api/v2/clinics", "POST /api/organization/clinics/"),
    "create ward": ("POST /api/v2/wards", "POST /api/wards/wards/"),
    "add bed": ("POST /api/v2/wards/{}/beds", "POST /api/wards/beds/"),
    "create lab order": ("POST /api/v2/laboratory/orders", "POST /api/laboratory/orders/"),
    "cancel lab order": (
        "POST /api/v2/laboratory/orders/{}/cancel",
        "POST /api/laboratory/orders/{}/cancel/",
    ),
    "create referral": ("POST /api/v2/referrals", "POST /api/referrals/"),
    "record vital signs": ("POST /api/v2/nursing/vitals", "POST /api/nursing/vital-signs/"),
    "add nursing task": ("POST /api/v2/nursing/tasks", "POST /api/nursing/tasks/"),
    "issue one-line invoice": ("POST /api/v2/billing/invoices", "POST /api/billing/invoices/"),
    "book appointment": ("POST /api/v2/appointments", "POST /api/appointments/appointments/"),
}


def summary(rows, key):
    data = [v[key] for v in rows if v.get(key) is not None]
    return round(median(data), 3) if data else None


def write_csv(name, headers, rows):
    with (out / name).open("w", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(headers)
        writer.writerows(rows)


coverage = {a: {} for a in inventory}


def mark(arm, method, path, status):
    if method + " " + norm(path) not in coverage[arm] or status.startswith("paired"):
        coverage[arm][method + " " + norm(path)] = status


rows = []
paired = []
for key, case in sorted(cases.items(), key=lambda i: (i[1]["domain"], i[0])):
    stats = timings.get(key, {})
    valid = all(
        arm in stats
        and len(stats[arm]) == 3
        and all(x["status"] == {"200": x["attempts"]} for x in stats[arm])
        for arm in inventory
    )
    card = [case.get(a, {}).get("page_rows") for a in ("rust", "django")]
    shape = [case.get(a, {}).get("shape") for a in ("rust", "django")]
    if not valid:
        tier = "no valid paired timing"
    elif shape[0] != shape[1]:
        tier = "different envelopes"
    elif shape[0] == "object":
        tier = "object or aggregate"
    elif card == [0, 0]:
        tier = "both result sets empty"
    elif min(card) == 0:
        tier = "one result set empty"
    elif card[0] == card[1]:
        tier = "same nonzero page size"
    else:
        tier = "different nonzero page sizes"
    metrics = []
    for arm in ("rust", "django"):
        v = stats.get(arm, [])
        metrics += [
            sum(x["attempts"] for x in v),
            summary(v, "p50_ms"),
            summary(v, "p95_ms"),
            summary(v, "p99_ms"),
            summary(v, "mean_bytes"),
        ]
        method = "POST" if arm == "rust" and key.startswith("search/omni") else "GET"
        state = "paired HTTP read" if valid else "no successful paired timing"
        mark(arm, method, case["contract"][arm], state)
    rows.append([case["domain"], key, tier, *card, *metrics])
    if valid:
        paired.append((key, metrics[1], metrics[6], tier))
write_csv(
    "workflow-reads.csv",
    [
        "domain",
        "workflow",
        "result_set",
        "rust_page_rows",
        "django_page_rows",
        *[
            a + "_" + m
            for a in ("rust", "django")
            for m in ("requests", "p50_ms", "p95_ms", "p99_ms", "mean_bytes")
        ],
    ],
    rows,
)
by_domain = collections.defaultdict(list)
for key, rust_ms, django_ms, tier in paired:
    by_domain[cases[key]["domain"]].append((rust_ms, django_ms, tier))
domain_rows = []
for domain, observations in sorted(by_domain.items()):
    ratios = [django_ms / rust_ms for rust_ms, django_ms, _ in observations]
    matched_pages = sum(tier == "same nonzero page size" for _, _, tier in observations)
    domain_rows.append(
        [
            domain,
            len(ratios),
            matched_pages,
            round(median(ratios), 2),
            round(min(ratios), 2),
            round(max(ratios), 2),
        ]
    )
write_csv(
    "domain-summary.csv",
    [
        "domain",
        "paired_reads",
        "same_nonempty_page_size",
        "median_django_to_rust_p50_ratio",
        "min_django_to_rust_p50_ratio",
        "max_django_to_rust_p50_ratio",
    ],
    domain_rows,
)
rows = []
for key, stats in writes.items():
    good = all(len(v) == 3 and all(x["complete"] for x in v) for v in stats.values())
    columns = []
    for idx, arm in enumerate(("rust", "django")):
        v = stats[arm]
        columns += [
            sum(x["attempts"] for x in v),
            summary(v, "p50_ms"),
            summary(v, "p95_ms"),
            summary(v, "p99_ms"),
        ]
        method, path = write_lookup[key][idx].split()
        mark(
            arm,
            method,
            path,
            "paired verified write" if good else "write attempted; paired verification incomplete",
        )
    rows.append([key, good, *columns])
write_csv(
    "workflow-writes.csv",
    [
        "workflow",
        "verified_both",
        *[
            a + "_" + m
            for a in ("rust", "django")
            for m in ("requests", "p50_ms", "p95_ms", "p99_ms")
        ],
    ],
    rows,
)
for arm, native in role_phase["additional_native_reads"].items():
    for name, row in native.items():
        path = ("/api/v2/" if arm == "rust" else "/api/") + name
        if "attempts" in row and row["status"] == {"200": row["attempts"]}:
            mark(arm, "GET", path, "individual backend timing only")
        elif "preflight" in row:
            mark(arm, "GET", path, "individual backend preflight only")
coverage_counts = {}
all_routes = []
for arm, ops in inventory.items():
    counter = collections.Counter()
    for op in ops:
        method, path = op.split()
        state = coverage[arm].get(method + " " + norm(path), "outside timed workloads")
        counter[state] += 1
        all_routes.append([arm, method, path, state])
    coverage_counts[arm] = dict(counter)
write_csv("http-coverage.csv", ["backend", "method", "route_template", "evidence"], all_routes)
release_routes = set(inventory["rust"])
write_csv(
    "rust-checkout-delta.csv",
    ["operation", "presence"],
    [[op, "checkout only"] for op in sorted(checkout_routes - release_routes)]
    + [[op, "pinned release only"] for op in sorted(release_routes - checkout_routes)],
)
mrows = []
for label, report in [
    ("domain-balanced reads", reads_phase["mixed"]),
    ("role-weighted reads", role_phase["weighted_mix"]),
    ("90% reads / 10% writes", traffic_phase["runs"]),
]:
    for arm, v in report.items():
        for rate in (60, 150):
            group = [q for q in v if q["rate"] == rate]
            assert len(group) == 3
            mrows.append(
                [
                    label,
                    arm,
                    rate,
                    sum(q["attempts"] for q in group),
                    sum(q["status"].get("200", 0) for q in group),
                    *[
                        summary(group, k)
                        for k in (
                            "goodput_rps",
                            "p50_ms",
                            "p95_ms",
                            "p99_ms",
                            "scheduled_p99_ms",
                            "cpu_ms_per_attempt",
                            "sql_calls_per_attempt",
                            "sql_ms_per_attempt",
                        )
                    ],
                ]
            )
write_csv(
    "mixed-load.csv",
    [
        "workload",
        "backend",
        "offered_rps",
        "attempts",
        "correct_responses",
        "goodput_rps",
        "http_p50_ms",
        "http_p95_ms",
        "http_p99_ms",
        "scheduled_p99_ms",
        "api_cpu_ms_per_attempt",
        "sql_calls_per_attempt",
        "sql_execution_ms_per_attempt",
    ],
    mrows,
)
for a, v in traffic_phase["runs"].items():
    for q in v:
        assert q["verified_write_rows"] == q["acknowledged_writes"]
stats = {
    "paired_reads": len(paired),
    "paired_read_domains": sorted({cases[k]["domain"] for k, *_ in paired}),
    "lower_rust_median_read": sum(x < y for _, x, y, _ in paired),
    "selected_result_shapes": dict(collections.Counter(v[3] for v in paired)),
    "verified_paired_writes": sum(
        len(x) == 3 and len(y) == 3 and all(v["complete"] for v in x + y)
        for x, y in ((z["rust"], z["django"]) for z in writes.values())
    ),
    "http_coverage": coverage_counts,
}
evidence = {
    "coverage_summary": stats,
    "unit": "milliseconds unless otherwise specified",
    "rust_release": reads_phase["release"],
    "django_source_tree": reads_phase.get("django_source_tree")
    or subprocess.check_output(["git", "rev-parse", "HEAD:backend"], text=True).strip(),
    "floor_gib": 70,
    "paired_read_phase": reads_phase,
    "clinical_load_phase": role_phase,
    "business_and_services_phase": services_phase,
    "mixed_read_write_phase": traffic_phase,
    "scaled_registry_phase": scale,
}
(out / "measurements.json").write_text(json.dumps(evidence, indent=1, ensure_ascii=True) + "\n")
print(json.dumps(stats, indent=1))
