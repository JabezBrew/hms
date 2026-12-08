"""Timed HTTP writes in disposable native schemas with independent database checks."""

from collections import Counter
from datetime import datetime, timedelta, timezone
import hashlib
import http.client
import json
import re
import time
from uuid import UUID

from rust_read import TEST
from system_benchmark import percentile


DJANGO_CONTEXT = """
import django, json
django.setup()
from apps.users.models import PractitionerProfile
from apps.core.models import Facility
from apps.wards.models import Ward
from apps.organization.models import Clinic
from apps.laboratory.models import LabTestCatalog
from apps.billing.models import Service
from apps.appointments.models import AppointmentType,PractitionerAvailabilityRule
from django.utils import timezone
f=Facility.objects.get(code="TRIAL")
pr=PractitionerProfile.objects.get(staff__user__username="TRIAL-doctor")
clinic=Clinic.objects.filter(facility=f,department__core_department__isnull=False).exclude(department__core_department__department_type="emergency").first()
booking=Clinic.objects.create(facility=f,department=clinic.department,name='Synthetic appointment clinic',code='BMK-SLOTS')
PractitionerAvailabilityRule.objects.create(name='Synthetic availability',facility=f,practitioner=pr,clinic=booking,
    days_of_week=list(range(7)),start_time='09:00',end_time='17:00',slot_duration=15,active_from=timezone.localdate(),
    created_by=pr.staff.user)
appointment_type=AppointmentType.objects.filter(is_active=True).first()
ward=Ward.objects.filter(department__facility=f).first()
print(json.dumps(dict(practitioner=str(pr.pk),clinic=str(clinic.pk),booking=str(booking.pk),appointment_type=str(appointment_type.pk),department=str(clinic.department_id),
ward=str(ward.pk),test=str(LabTestCatalog.objects.get(facility=f,code="TRIAL").pk),
service=str(Service.objects.filter(facility=f,is_active=True).first().pk))))
"""


def context(ctx, arm, patient):
    if arm == "django":
        data = json.loads(ctx.exec(arm, ["python", "-c", DJANGO_CONTEXT]))
    else:

        def scalar(q):
            return str(UUID(ctx.sql(arm, q)))

        admission = ctx.sql(
            arm,
            "SELECT id, patient_id FROM admission_cases WHERE status='admitted' ORDER BY id LIMIT 1",
        )
        admission, inpatient = (str(UUID(v)) for v in admission.split("|"))
        data = {
            "admission": admission,
            "inpatient": inpatient,
            "test": TEST,
            "service": scalar("SELECT id FROM service_prices WHERE active ORDER BY id LIMIT 1"),
            "ward": scalar("SELECT id FROM wards ORDER BY id LIMIT 1"),
            "clinic": scalar("SELECT id FROM clinics ORDER BY id LIMIT 1"),
        }
    return {**data, "patient": patient}


# One local transaction per normal business request. The independent count has
# the same intended unit on both arms, including cancellations as a transition.
TABLES = {
    "register patient": ("patients", "users_patientprofile"),
    "open outpatient encounter": ("encounters", "wards_encounter"),
    "create clinic": ("clinics", "organization_clinic"),
    "create ward": ("wards", "wards_ward"),
    "add bed": ("beds", "wards_bed"),
    "create lab order": ("lab_orders", "laboratory_laborder"),
    "cancel lab order": (
        "lab_orders WHERE status='cancelled'",
        "laboratory_laborder WHERE status='cancelled'",
    ),
    "create referral": ("referrals", "referrals_referral"),
    "record vital signs": ("patient_vitals", "nursing_vitalsigns"),
    "add nursing task": ("nursing_tasks", "nursing_nursingtask"),
    "issue one-line invoice": ("invoices", "billing_invoice"),
    "book appointment": ("appointments", "appointments_appointment"),
}


def request(name, arm, d, i):
    rust = arm == "rust"
    p = d["patient"]
    stamp = (datetime.now(timezone.utc) + timedelta(minutes=i)).isoformat()
    word = (
        hashlib.sha256(str(i).encode())
        .hexdigest()[:12]
        .translate(str.maketrans("0123456789", "ghijklmnop"))
    )
    code = f"BMK{i:05d}"
    if name == "register patient":
        base = {
            "first_name": "Trial" + word,
            "last_name": "Synthetic" + word[::-1],
            "date_of_birth": f"{1970 + i % 48}-{i % 12 + 1:02}-{i % 28 + 1:02}",
        }
        return (
            ("/api/v2/patients", {**base, "sex": "unknown"})
            if rust
            else (
                "/api/patients/register/",
                {
                    **base,
                    "email": word + "@trial.invalid",
                    "admission_details": {
                        "type": "outpatient",
                        "department_id": d["department"],
                        "clinic_id": d["clinic"],
                    },
                },
            )
        )
    if name == "open outpatient encounter":
        base = {"patient_id": p, "encounter_type": "outpatient"}
        return (
            ("/api/v2/encounters", base)
            if rust
            else (
                "/api/encounters/",
                {
                    **base,
                    "clinic_id": d["clinic"],
                    "practitioner_id": d["practitioner"],
                    "status": "in-progress",
                    "start_time": datetime.now(timezone.utc).isoformat(),
                },
            )
        )
    if name == "create clinic":
        base = {"code": code, "name": "Benchmark clinic " + word}
        return (
            ("/api/v2/clinics", base)
            if rust
            else ("/api/organization/clinics/", {**base, "department": d["department"]})
        )
    if name == "create ward":
        label = "Benchmark ward " + word
        return (
            ("/api/v2/wards", {"name": label, "code": code})
            if rust
            else (
                "/api/wards/wards/",
                {
                    "name": label,
                    "ward_type": "general",
                    "total_beds": 0,
                    "base_rate_per_night": "1",
                    "auto_create_beds": False,
                },
            )
        )
    if name == "add bed":
        return (
            (f"/api/v2/wards/{d['ward']}/beds", {"bed_code": code})
            if rust
            else (
                "/api/wards/beds/",
                {"ward": d["ward"], "bed_number": code, "bed_type": "standard"},
            )
        )
    if name == "create lab order":
        base = {"priority": "routine", "test_ids": [d["test"]]}
        return (
            ("/api/v2/laboratory/orders", {**base, "patient_id": p})
            if rust
            else (
                "/api/laboratory/orders/",
                {**base, "patient": p, "ordering_provider": d["practitioner"]},
            )
        )
    if name == "cancel lab order":
        key = str(UUID(int=i))
        return (
            (
                f"/api/v2/laboratory/orders/{key}/cancel"
                if rust
                else f"/api/laboratory/orders/{key}/cancel/"
            ),
            {"cancellation_reason": "Synthetic benchmark cancellation"},
        )
    if name == "create referral":
        return (
            (
                "/api/v2/referrals",
                {
                    "patient_id": p,
                    "to_service": "General",
                    "priority": "routine",
                    "reason": "Synthetic benchmark referral",
                },
            )
            if rust
            else (
                "/api/referrals/",
                {
                    "patient": p,
                    "referred_to_department": "General",
                    "urgency": "routine",
                    "reason": "Synthetic benchmark referral",
                    "referring_provider": d["practitioner"],
                },
            )
        )
    if name == "record vital signs":
        return (
            (
                "/api/v2/nursing/vitals",
                {
                    "admission_case_id": d["admission"],
                    "patient_id": d["inpatient"],
                    "recorded_at": stamp,
                    "pulse": 72,
                },
            )
            if rust
            else (
                "/api/nursing/vital-signs/",
                {
                    "patient": p,
                    "recorded_by": d["practitioner"],
                    "recorded_at": stamp,
                    "heart_rate": 72,
                },
            )
        )
    if name == "add nursing task":
        return (
            (
                "/api/v2/nursing/tasks",
                {
                    "admission_case_id": d["admission"],
                    "patient_id": d["inpatient"],
                    "due_at": stamp,
                    "task_type": "observation",
                    "title": "Benchmark observation",
                },
            )
            if rust
            else (
                "/api/nursing/tasks/",
                {
                    "patient": p,
                    "task_type": "vitals",
                    "description": "Benchmark observation",
                    "scheduled_time": stamp,
                },
            )
        )
    if name == "issue one-line invoice":
        today = datetime.now(timezone.utc).date()
        return (
            (
                "/api/v2/billing/invoices",
                {"patient_id": p, "service_price_id": d["service"], "quantity": 1},
            )
            if rust
            else (
                "/api/billing/invoices/",
                {
                    "patient": p,
                    "invoice_date": str(today),
                    "due_date": str(today + timedelta(days=14)),
                    "items": [
                        {"service": d["service"], "quantity": 1, "description": "Benchmark service"}
                    ],
                },
            )
        )
    if name == "book appointment":
        slot = datetime.now(timezone.utc).replace(
            hour=10, minute=0, second=0, microsecond=0
        ) + timedelta(days=i + 1)
        end = (slot + timedelta(minutes=15)).isoformat()
        return (
            (
                "/api/v2/appointments",
                {
                    "patient_id": p,
                    "clinic_id": d["clinic"],
                    "starts_at": slot.isoformat(),
                    "ends_at": end,
                },
            )
            if rust
            else (
                "/api/appointments/appointments/",
                {
                    "patient": p,
                    "clinic": d["booking"],
                    "appointment_type": d["appointment_type"],
                    "practitioner": d["practitioner"],
                    "start_time": slot.isoformat(),
                    "end_time": end,
                },
            )
        )
    raise ValueError("Unknown write")


def exercise(ctx, fixture, arm, name, client, offset, n):
    client.refresh()
    table = TABLES[name][0 if arm == "rust" else 1]

    def count():
        return int(ctx.sql(arm, "SELECT count(*) FROM " + table))

    baseline = count()
    durations = []
    identifiers = []
    codes = Counter()
    fields = set()
    with_client = http.client.HTTPConnection("127.0.0.1", ctx.ports[arm], timeout=15)
    try:
        for i in range(offset, offset + n):
            path, payload = request(name, arm, fixture, i)
            headers = {
                "Authorization": "Bearer " + client.token,
                "Content-Type": "application/json",
            }
            start = time.perf_counter()
            with_client.request("POST", path, json.dumps(payload), headers)
            res = with_client.getresponse()
            raw = res.read()
            elapsed = (time.perf_counter() - start) * 1000
            codes[str(res.status)] += 1
            if res.status not in (200, 201):
                try:
                    error = json.loads(raw)
                    if isinstance(error, dict):
                        for key in error:
                            if re.fullmatch("[a-z_]{1,45}", key):
                                fields.add(key)
                        code = error.get("error")
                        if isinstance(code, dict) and re.fullmatch(
                            "[a-z_]{1,60}", str(code.get("code", ""))
                        ):
                            fields.add(code["code"])
                except ValueError:
                    pass
                break
            durations.append(elapsed)
            value = json.loads(raw)
            value = value.get("data", value) if isinstance(value, dict) else {}
            if value.get("id"):
                identifiers.append(str(UUID(str(value["id"]))))
    finally:
        with_client.close()
    delta = count() - baseline
    verified = verify_ids(ctx, arm, table, identifiers) if identifiers else None
    committed = verified == n if len(identifiers) == n else delta == n
    return {
        "status": dict(codes),
        "committed_count_delta": delta,
        "verified_response_ids": verified,
        "attempts": sum(codes.values()),
        "complete": len(durations) == n and committed,
        "p50_ms": percentile(durations, 0.5),
        "p95_ms": percentile(durations, 0.95),
        "p99_ms": percentile(durations, 0.99),
        "error_fields": sorted(fields),
    }


def verify_ids(ctx, arm, table, identifiers):
    if not identifiers:
        return 0
    safe = [str(UUID(str(value))) for value in identifiers]
    values = ",".join(f"'{value}'" for value in safe)
    conjunction = " AND " if " WHERE " in table else " WHERE "
    return int(
        ctx.sql(arm, "SELECT count(*) FROM " + table + conjunction + "id IN (" + values + ")")
    )


def run_writes(ctx, fixtures, clients, names=None, contexts=None):
    contexts = contexts or {a: context(ctx, a, f[1]) for a, f in fixtures.items()}
    results = {}
    for name in names or TABLES:
        rounds = {a: [] for a in clients}
        for index in range(3):
            for arm in list(clients)[:: 1 if index % 2 == 0 else -1]:
                if not rounds[arm] or rounds[arm][-1]["complete"]:
                    row = exercise(ctx, contexts[arm], arm, name, clients[arm], 1 + index * 40, 40)
                    rounds[arm].append(row)
            if not all(v[-1]["complete"] for v in rounds.values()):
                break
        results[name] = rounds
        print(
            "Write",
            name,
            [(a, v[-1]["status"], v[-1]["committed_count_delta"]) for a, v in rounds.items()],
            flush=True,
        )
    return results
