"""Time a one-minute hospital read workload after growing the registry and order book."""

import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path

from environment import environment
from rust_read import ACTOR, FACILITY, TEST
from system_benchmark import Client, mix, summarize
from system_fixture import ARMS, assign_chronicle_case, pharmacy_queue, prepare
from system_routes import preflight, unpack

ADDITIONS = 10_000
WORKFLOWS = (
    "patients",
    "laboratory/orders",
    "patients/{patient}/chronicle/timeline",
    "wards/board",
    "billing/service-catalog",
    "pharmacy/dispensing-queue",
)

DJANGO_BATCH = """
import django
import sys
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

django.setup()
from django.db import transaction
from apps.core.models import Facility
from apps.users.models import PatientProfile, PractitionerProfile, User
from apps.laboratory.models import LabOrder, LabOrderTest, LabTestCatalog

facility = Facility.objects.get(code="TRIAL")
provider = PractitionerProfile.objects.get(staff__user__username="TRIAL-doctor")
test = LabTestCatalog.objects.get(facility=facility, code="TRIAL")
size = int(sys.argv[1])
base = datetime(2024, 1, 1, tzinfo=timezone.utc)
with transaction.atomic():
    for start in range(1, size + 1, 500):
        indices = range(start, min(size + 1, start + 500))
        accounts = [User(username=f"scale-{i}", email=f"scale-{i}@trial.invalid",
                         password="!", first_name="Synthetic", last_name=f"Size{i}",
                         date_of_birth=date(2000, 1, 1), primary_facility=facility)
                    for i in indices]
        User.objects.bulk_create(accounts)
        patients = [PatientProfile(id=UUID(int=1_000_000+i), user=u, facility=facility,
                                   medical_record_number=f"SIZE-{i}") for i,u in zip(indices,accounts)]
        PatientProfile.objects.bulk_create(patients)
        orders = [LabOrder(id=UUID(int=2_000_000+i), order_number=f"SIZE-{i}", facility=facility,
                           patient=p, ordering_provider=provider, status="ordered", priority="routine",
                           ordered_at=base+timedelta(seconds=i)) for i,p in zip(indices,patients)]
        LabOrder.objects.bulk_create(orders)
        for order in orders:
            order.created_at = order.ordered_at
        LabOrder.objects.bulk_update(orders, ["created_at"])
        LabOrderTest.objects.bulk_create([LabOrderTest(order=o, test=test, facility=facility) for o in orders])
"""


def grow(ctx):
    ctx.sql(
        "rust",
        f"""
        BEGIN;
        INSERT INTO patients(id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status)
            SELECT lpad(to_hex(1000000+i),32,'0')::uuid,'{FACILITY}','SIZE-'||i,
                   'Synthetic','Size'||i,'2000-01-01','unknown','active'
              FROM generate_series(1,{ADDITIONS}) i;
        INSERT INTO lab_orders(id,facility_id,patient_id,priority,status,ordered_by_user_id,ordered_at)
            SELECT lpad(to_hex(2000000+i),32,'0')::uuid,'{FACILITY}',lpad(to_hex(1000000+i),32,'0')::uuid,
                   'routine','ordered','{ACTOR}',TIMESTAMPTZ '2024-01-01' + i * INTERVAL '1 second'
              FROM generate_series(1,{ADDITIONS}) i;
        INSERT INTO lab_order_tests(order_id,test_id)
            SELECT lpad(to_hex(2000000+i),32,'0')::uuid,'{TEST}' FROM generate_series(1,{ADDITIONS}) i;
        COMMIT;
    """,
    )
    ctx.exec("django", ["python", "-c", DJANGO_BATCH, str(ADDITIONS)])
    counts = {}
    for arm, patient_table, code, order_table in (
        ("rust", "patients", "patient_code", "lab_orders"),
        ("django", "users_patientprofile", "medical_record_number", "laboratory_laborder"),
    ):
        result = ctx.sql(
            arm,
            f"""
            SELECT count(DISTINCT p.id), count(o.id) FROM {patient_table} p
            LEFT JOIN {order_table} o ON o.patient_id=p.id WHERE p.{code} LIKE 'SIZE-%';
        """,
        )
        patients, orders = map(int, result.split("|"))
        if patients != ADDITIONS or orders != ADDITIONS:
            raise RuntimeError("Scaled registry fixture failed its joined count check")
        counts[arm] = {"added_patients": patients, "added_linked_orders": orders}
        ctx.sql(arm, "ANALYZE;")
    return counts


def match_visible_cases(ctx, fixtures):
    endpoints = ("/api/v2/admissions/cases", "/api/v2/discharges")
    targets = []
    for path in endpoints:
        status, body = ctx.http("rust", "GET", path + "?limit=20", fixtures["rust"][2])
        if status != 200 or not isinstance(unpack(body), list):
            raise RuntimeError("Could not establish the reference case queue size")
        targets.append(len(unpack(body)))
    setup = """
import django,sys
django.setup()
from django.db import transaction
from django.utils.timezone import now
from apps.admissions.models import AdmissionCase
from apps.core.models import Facility
from apps.discharge.models import DischargeCase, DischargeTask
from apps.users.models import PatientProfile
from apps.wards.models import Admission
f = Facility.objects.get(code="TRIAL")
pool = PatientProfile.objects.filter(facility=f, medical_record_number__startswith="SIZE-").order_by("pk")
with transaction.atomic():
    live = AdmissionCase.objects.filter(facility=f).exclude(status__in=["completed","cancelled"]).count()
    for patient in pool[:max(0,int(sys.argv[1])-live)]:
        AdmissionCase.objects.create(facility=f, patient=patient, status=AdmissionCase.Status.AWAITING_CLEARANCE)
    billing = DischargeTask.TaskType.BILLING_CLEARANCE
    visible = DischargeCase.objects.filter(facility=f,tasks__task_type=billing).exclude(status="finalized").count()
    for patient in pool[:max(0,int(sys.argv[2])-visible)]:
        admission = Admission.objects.create(facility=f, patient=patient, status="pending_discharge")
        stamp = now()
        case = DischargeCase.objects.create(facility=f, patient=patient, admission=admission, medical_ready_at=stamp, billing_cutoff_at=stamp)
        DischargeTask.objects.create(case=case, task_type=billing, assigned_role="billing", blocking=True)
"""
    ctx.exec("django", ["python", "-c", setup, *map(str, targets)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Choose a new output path")
    report = {"floor_gib": float(os.environ["HMS_TRIAL_MIN_FREE_GIB"]), "runs": {}}
    with environment(ARMS) as ctx, ExitStack() as cleanup:
        fixtures = prepare(ctx)
        assign_chronicle_case(ctx, fixtures)
        pharmacy_queue(ctx, fixtures)
        report["fixture"] = grow(ctx)
        match_visible_cases(ctx, fixtures)
        info, ready = preflight(ctx, fixtures)
        report["workflows"] = {name: info[name] for name in WORKFLOWS}
        groups = {name: [ready[name]] for name in WORKFLOWS}
        for name in WORKFLOWS:
            for arm in ARMS:
                if info[name][arm].get("page_rows") == 0:
                    raise RuntimeError("Empty scaled workload result")
        clients = {arm: Client(ctx, arm, fixture) for arm, fixture in fixtures.items()}
        for client in clients.values():
            cleanup.callback(client.close)
        report["matched_case_reads"] = {}
        for key in (
            "admissions/cases",
            "admissions/cases/{sample}",
            "discharges",
            "discharges/{sample}",
        ):
            if key not in ready:
                if key.endswith("/{sample}"):
                    continue
                raise RuntimeError("Missing matched hospital queue")
            case = ready[key]
            sizes = [info[key][arm].get("page_rows") for arm in ARMS]
            if not key.endswith("/{sample}") and (sizes[0] != sizes[1] or not sizes[0]):
                raise RuntimeError(f"Case queue page sizes differ for {key}: {sizes}")
            timings = {arm: [] for arm in ARMS}
            for rep in range(3):
                for arm in list(ARMS)[:: 1 if rep % 2 == 0 else -1]:
                    clients[arm].read(case)
                    timings[arm].append(summarize([clients[arm].read(case) for _ in range(100)]))
            report["matched_case_reads"][key] = {"timings": timings, "fixture": info[key]}
        for arm, client in clients.items():
            for cases in groups.values():
                client.read(cases[0])
            row = mix(client, groups, 150, 60, 77)
            report["runs"][arm] = row
            print(
                "Scaled hospital reads",
                arm,
                row["goodput_rps"],
                row["scheduled_p99_ms"],
                row["status"],
                flush=True,
            )
    report["cleanup_verified"] = True
    args.output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
