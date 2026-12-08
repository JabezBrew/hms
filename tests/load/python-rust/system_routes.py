"""Explicit matches between workflows in the release and the Django API."""

from dataclasses import dataclass
import re
from uuid import UUID


# domain | Rust API suffix | Django API suffix. Entries with query parameters supply
# the documented filter. $patient is the synthetic patient in each database.
PAIRS = """
System|health/alive|health/alive
System|health/ready|health/ready
System|system/deployment-capabilities|settings/deployment-capabilities
Session|auth/me|users/users/me
Session|auth/mfa/status|auth/mfa/status
Session|auth/sessions|users/sessions
Patients|patients|users/patients
Patients|patients/$patient|users/patients/$patient
Patients|patients/validation-rules|patients/validation-rules
Chronicle|patients/$patient/chronicle|clinical-notes/chronicle/$patient/context
Chronicle|patients/$patient/chronicle/timeline|clinical-notes/chronicle/$patient/timeline
Clinical|patients/$patient/clinical/notes|clinical-notes/entries?patient=$patient
Clinical|patients/$patient/clinical/prescriptions|clinical-notes/prescriptions?patient=$patient
Clinical|patients/$patient/clinical/chart-entries|charts/entries/by-patient?patient_id=$patient
Clinical|patients/$patient/clinical/allergies|drug-safety/safety/patient_allergies?patient_id=$patient
Clinical|clinical/note-templates|clinical-notes/templates
Visits|visits|encounters/visits
Encounters|encounters|encounters
Triage|triage|encounters/triage
Scheduling|appointments|appointments/appointments
Scheduling|appointment-types|appointments/types
Scheduling|scheduling/appointment-series?patient_id=$patient|appointments/recurring-rules?patient=$patient
Scheduling|scheduling/exceptions|appointments/blocked-times
Scheduling|scheduling/templates|appointments/availability-rules
Organization|clinics|organization/clinics
Organization|admin/org-units|organization/units
Staff|admin/practitioners|users/practitioners
Staff|admin/staff|users/staff
Ward|wards|wards/wards
Ward|wards/board|ward-board
Ward|wards/analytics|wards/wards/analytics
Ward|wards/staff-assignments|wards/staff-assignments
Ward|wards/staff-roles|wards/staff-roles
Admissions|admissions/cases|admissions/cases
Discharge|discharges|discharges/cases
Nursing|nursing/vitals|nursing/vital-signs
Nursing|nursing/tasks|nursing/tasks
Nursing|nursing/alerts|nursing/alerts
Nursing|nursing/handoffs|nursing/handoffs
Nursing|nursing/medication-administrations|nursing/medications
Nursing|nursing/treatment-sheets|nursing/treatment-sheet
Nursing|nursing/ward-stock-requests|nursing/supply-requests
Nursing|nursing/fluid-balance?patient_id=$patient|nursing/fluid-balance?patient=$patient
Nursing|nursing/fluid-balance/summary?patient_id=$patient|nursing/fluid-balance/patient_summary?patient=$patient
Nursing|nursing/fluid-balance/trends?patient_id=$patient|nursing/fluid-balance/trends?patient=$patient
Laboratory|laboratory/orders|laboratory/orders
Laboratory|laboratory/test-catalog|laboratory/tests
Laboratory|laboratory/panels|laboratory/panels
Laboratory|laboratory/specimens|laboratory/specimens
Laboratory|laboratory/results|laboratory/results
Pharmacy|pharmacy/dispensing-queue|pharmacy/dispensing/pending
Pharmacy|pharmacy/controlled-substances/discrepancies|inventory/controlled-discrepancies
Pharmacy|pharmacy/controlled-substances/register|inventory/controlled-registers
Inventory|inventory/categories|inventory/categories
Inventory|inventory/items|inventory/items
Inventory|inventory/suppliers|inventory/suppliers
Inventory|inventory/storage-locations|inventory/locations
Inventory|inventory/stock-movements|inventory/movements
Inventory|inventory/standing-orders|inventory/standing-orders
Inventory|inventory/requisitions|inventory/requisitions
Inventory|inventory/transfers|inventory/transfers
Inventory|inventory/purchase-orders|inventory/purchase-orders
Inventory|inventory/goods-received-notes|inventory/grns
Inventory|inventory/dashboard-summary|inventory/analytics/dashboard
Billing|billing/cash-drawers|billing/cash-drawers
Billing|billing/cash-sessions|billing/cash-sessions
Billing|billing/dashboard-summary|billing/dashboard/metrics
Billing|billing/invoices|billing/invoices
Billing|billing/payments|billing/payments
Billing|billing/receipts|billing/receipts
Billing|billing/payment-intents|billing/payment-intents
Billing|billing/service-catalog|billing/services
Billing|billing/rules|billing/billing-rules
Billing|billing/settlements|billing/settlements
Insurance|billing/insurance-plans|billing/insurance-plans
Insurance|billing/insurance-providers|billing/insurance-providers
Insurance|billing/patient-insurances|billing/patient-insurances
Insurance|nhis/claims|billing/claims
Insurance|nhis/batches|billing/nhis/batches
Insurance|nhis/exports|billing/nhis/exports
Insurance|nhis/remittance-imports|billing/nhis/remittances
Insurance|nhis/service-mappings|billing/payer-service-codes
Referrals|referrals|referrals
Referrals|referrals/clinic-waitlist|referrals/clinic-waitlist
Referrals|referrals/sla-dashboard|referrals/sla-dashboard
Consent|consents|consent/grants
Notifications|notifications|notifications/inbox
Notifications|notifications/counts|notifications/inbox/counts
Dashboard|dashboards/admin-v2/capacity|dashboards/admin-v2/capacity
Audit|admin/audit-events|admin/audit-logs
Search|search/omni?q=Synthetic|search/omni?q=Synthetic
"""


def pattern(path):
    return re.sub(r"\{[^}]+\}", "{}", path.split("?")[0].rstrip("/"))


def make_path(arm, suffix, patient, bounded):
    path, sep, query = suffix.partition("?")
    base = ("/api/v2/" if arm == "rust" else "/api/") + path + ("/" if arm == "django" else "")
    if bounded and not path.endswith("fluid-balance/summary"):
        query += ("&" if query else "") + ("limit=20" if arm == "rust" else "page_size=20")
    return (base + ("?" + query if query else "")).replace("$patient", patient)


def unpack(body):
    if isinstance(body, list):
        return body
    if isinstance(body, dict):
        return body.get("results", body.get("data", body))
    return None


def signature(body):
    value = unpack(body)
    if isinstance(value, list):
        ids = [str(x.get("id", x.get("uuid", ""))) for x in value if isinstance(x, dict)]
        return ("list", len(value), tuple(ids))
    if isinstance(value, dict) and value:
        if "error" in value or "detail" in value and len(value) == 1:
            return None
        return ("object", tuple(sorted(value.keys())), str(value.get("id", "")))
    return None


@dataclass
class Case:
    name: str
    domain: str
    paths: dict
    expected: dict


def preflight(ctx, fixtures):
    from system_fixture import rust_operations, django_operations

    contracts = {
        k: {pattern(v[4:]) for v in values if v.startswith("GET ")}
        for k, values in [("rust", rust_operations()), ("django", django_operations(ctx))]
    }
    info, ready = {}, {}
    arms = ("rust", "django")

    def evaluate(name, domain, paths, templates):
        row = info[name] = {"domain": domain, "contract": templates}
        expected, example = {}, {}
        for arm in arms:
            if arm == "rust" and name.startswith("search/omni"):
                status, body = ctx.http(
                    arm,
                    "POST",
                    "/api/v2/search/omni",
                    fixtures[arm][2],
                    {"q": "Synthetic", "limit": 20},
                )
            else:
                status, body = ctx.http(arm, "GET", paths[arm], fixtures[arm][2])
            sig = signature(body) if status == 200 else None
            row[arm] = {"status": status, "shape": sig[0] if sig else None}
            if sig and sig[0] == "list":
                row[arm]["page_rows"] = sig[1]
            if sig:
                expected[arm] = sig
                example[arm] = unpack(body)
        if len(expected) == 2:
            ready[name] = Case(name, domain, paths, expected)
        return example

    for line in PAIRS.strip().splitlines():
        domain, r, d = line.split("|")
        subs = {"rust": r, "django": d}
        paths = {a: make_path(a, subs[a], fixtures[a][1], True) for a in arms}
        templates = {a: pattern(make_path(a, subs[a], "{id}", False)) for a in arms}
        name = r.replace("$patient", "{patient}")
        if not all(templates[a] in contracts[a] for a in arms) and not name.startswith(
            "search/omni"
        ):
            info[name] = {
                "domain": domain,
                "contract": templates,
                "reason": "path outside selected contract",
            }
            continue
        examples = evaluate(name, domain, paths, templates)
        if any("$" in v or "?" in v for v in subs.values()) or len(examples) != 2:
            continue
        detail_templates = {a: templates[a] + "/{}" for a in arms}
        if not all(detail_templates[a] in contracts[a] for a in arms):
            continue
        if not all(
            isinstance(examples[a], list)
            and examples[a]
            and isinstance(examples[a][0], dict)
            and examples[a][0].get("id")
            for a in arms
        ):
            continue
        details = {}
        for a in arms:
            try:
                entity = str(UUID(str(examples[a][0]["id"])))
            except (ValueError, TypeError):
                break
            details[a] = make_path(a, subs[a] + "/" + entity, fixtures[a][1], False)
        if len(details) == 2:
            evaluate(name + "/{sample}", domain, details, detail_templates)
    return info, ready
