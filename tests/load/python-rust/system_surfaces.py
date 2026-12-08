"""Warm read profiles for additional documented surfaces with no timed equivalent."""

from system_benchmark import summarize
from system_routes import Case, signature


# These local-only workflows have no established one-to-one benchmark counterpart.
# Comparing latency across different rows in this list would be misleading.
NATIVE = {
    "rust": [
        "ops/clinical-budgets",
        "ops/database",
        "ops/db-pool",
        "ops/overview",
        "ops/payload",
        "ops/performance",
        "ops/request-context-cache",
        "ops/route-latency",
        "ops/service-errors",
        "ops/slow-query-fingerprints",
        "ops/rum",
        "ops/frontend",
        "realtime/subscriptions",
        "clinics",
        "staff/directory",
        "admin/authority-appointments",
        "admin/permission-assignments",
        "admin/access-grants",
        "admin/position-templates",
        "admin/positions",
        "admin/committees",
        "admin/network-policy",
        "admin/features",
        "care-areas/my-work",
        "inventory/stock-batches",
        "inventory/standing-order-templates",
        "billing/service-prices",
        "pharmacy/dispensing-locations",
        "nursing/prn-orders",
        "dashboards/snapshot",
        "patients/context",
        "auth/network-access",
        "auth/assurance",
    ],
    "django": [
        "dashboards/admin-v2/workforce",
        "dashboards/admin-v2/compliance",
        "dashboards/my-work",
        "dashboards/clinic",
        "dashboards/nurse",
        "dashboards/inpatient",
        "dashboards/reception",
        "admin/audit-logs/stats",
        "admin/audit-logs/filters",
        "ai/feedback",
        "ai/observability/summary",
        "ai/sessions",
        "charts/templates",
        "charts/assignments",
        "charts/entries",
        "problems/codes",
        "workflows",
        "workflow-templates",
        "consultation-workflows",
        "clinical-note-workflows",
        "drug-safety/allergies",
        "drug-safety/alerts",
        "inventory/analytics/stock-valuation",
        "inventory/analytics/expiry-forecast",
        "inventory/analytics/supplier-performance",
        "organization/leadership-roles",
        "organization/unit-types",
        "organization/cross-coverage",
        "organization/ward-allocations",
        "organization/clinic-schedules",
        "organization/department-duty-types",
        "patients/recent",
        "wards/beds",
        "admissions/tasks",
        "discharges/tasks",
        "billing/service-categories",
        "billing/nhis/ar/insurance_aging",
        "inventory/expiry-trackers",
        "appointments/slots",
    ],
}


def native(ctx, clients, fixtures):
    from system_fixture import django_operations, rust_operations

    inventory = {"django": set(django_operations(ctx)), "rust": set(rust_operations())}
    result = {}
    for arm, suffixes in NATIVE.items():
        out = result[arm] = {}
        for suffix in suffixes:
            clients[arm].refresh()
            path = "/api/v2/" + suffix if arm == "rust" else "/api/" + suffix.rstrip("/") + "/"
            if "GET " + path not in inventory[arm]:
                out[suffix] = {"reason": "outside measured HTTP contract"}
                continue
            status, body = ctx.http(arm, "GET", path, clients[arm].token)
            expected = signature(body) if status == 200 else None
            out[suffix] = {"preflight": status}
            if expected:
                case = Case(suffix, "native", {arm: path}, {arm: expected})
                clients[arm].read(case)
                out[suffix].update(summarize([clients[arm].read(case) for _ in range(100)]))
    return result
