"""Disposable synthetic hospital and route inventory for the cross-domain trial."""

from concurrent.futures import ThreadPoolExecutor
import json
import subprocess
from uuid import UUID

import django_read
import rust_read
from environment import ROOT
import system_login


class Django:
    @staticmethod
    def env(password, secret):
        return {**django_read.env(password, secret), "DJANGO_SETTINGS_MODULE": "system_settings"}


ARMS = {"rust": rust_read, "django": Django}
REVISION = "733d13fd07f6a2bf414b7bdebc13dd9df501f36c"
SCHEMA = "backend-rs/openapi/hms-v2.openapi.json"


def rust_operations():
    doc = json.loads(subprocess.check_output(["git", "show", REVISION + ":" + SCHEMA], cwd=ROOT))
    return sorted(
        method.upper() + " " + path
        for path, methods in doc["paths"].items()
        for method in methods
        if method in {"get", "post", "put", "patch", "delete"}
    )


def django_operations(ctx):
    code = """
import django, json
django.setup()
from rest_framework.schemas.generators import EndpointEnumerator
from django.urls import URLPattern, URLResolver, get_resolver
enumerator = EndpointEnumerator()
ops = set()
def visit(patterns, prefix=''):
    for pattern in patterns:
        route = prefix + str(pattern.pattern)
        if isinstance(pattern, URLResolver):
            if route.startswith(('api/', '^api/')):
                visit(pattern.url_patterns, route)
            continue
        if not isinstance(pattern, URLPattern) or 'format' in route:
            continue
        path = enumerator.get_path_from_regex(route)
        if not path.startswith('/api/') or path.endswith('/.'):
            continue
        callback = pattern.callback
        if getattr(callback, 'cls', None):
            methods = enumerator.get_allowed_methods(callback)
        else:
            methods = ['UNRESOLVED']
        ops.update(method.upper()+' '+path for method in methods if method not in ('OPTIONS','HEAD'))
visit(get_resolver().url_patterns)
print(json.dumps(sorted(ops)))
"""
    return json.loads(ctx.exec("django", ["python", "-c", code]))


def provision(ctx, name):
    if name == "rust":
        actor = rust_read.prepare(ctx)
        ctx.exec(
            "rust",
            [
                "env",
                "HMS_ENV=development",
                "HMS_DEMO_SEED_PROFILE=smoke",
                "HMS_SEARCH_INDEX_REBUILD=true",
                "HMS_BOOTSTRAP_ADMIN_EMAIL=" + rust_read.OWNER_EMAIL,
                "HMS_BOOTSTRAP_ADMIN_PASSWORD=" + ctx.password,
                "hms-migrator",
            ],
        )
        for table, column in (
            ("user_permissions", "permission_code"),
            ("user_features", "feature_key"),
            ("user_patient_visibility", "visibility"),
        ):
            ctx.sql(
                "rust",
                f"INSERT INTO {table} (user_id,{column}) SELECT '{rust_read.ACTOR}', {column} "
                f"FROM {table} WHERE user_id=(SELECT id FROM users WHERE email='{rust_read.OWNER_EMAIL}') "
                "ON CONFLICT DO NOTHING;",
            )
        ctx.sql(
            "rust",
            f"INSERT INTO user_patient_visibility (user_id,visibility) SELECT "
            f"'{rust_read.ACTOR}', unnest(ARRAY['operational_summary','clinical_summary','full_clinical',"
            "'laboratory','prescription','billing','audit']) ON CONFLICT DO NOTHING;",
        )
        patient = str(
            UUID(
                ctx.sql(
                    "rust",
                    "SELECT n.patient_id FROM clinical_notes n JOIN patients p ON p.id=n.patient_id "
                    f"WHERE p.facility_id='{rust_read.FACILITY}' GROUP BY n.patient_id ORDER BY count(*) DESC,n.patient_id LIMIT 1",
                )
            )
        )
    else:
        actor = django_read.prepare(ctx)
        ctx.exec(
            "django",
            [
                "python",
                "manage.py",
                "seed_production_dataset",
                "--profile",
                "smoke",
                "--facility-code",
                "TRIAL",
                "--manifest",
                "/tmp/wide-seed.json",
            ],
        )
        ctx.sql(
            "django",
            "UPDATE users_user SET user_type='admin', is_staff=true WHERE username='TRIAL-doctor';",
        )
        patient = str(
            UUID(
                ctx.sql(
                    "django",
                    "SELECT n.patient_id FROM clinical_notes_noteentry n JOIN users_patientprofile p ON p.id=n.patient_id "
                    "WHERE p.facility_id=(SELECT id FROM core_facility WHERE code='TRIAL') GROUP BY n.patient_id "
                    "ORDER BY count(*) DESC,n.patient_id LIMIT 1",
                )
            )
        )
    ctx.sql(name, "ANALYZE;")
    ctx.start_api(name)
    token = (system_login if name == "rust" else django_read).login(ctx, actor)
    return actor, patient, token


def assign_chronicle_case(ctx, fixtures):
    # A real clinical assignment is required even for a facility administrator.
    patient = str(UUID(fixtures["rust"][1]))
    ctx.sql(
        "rust",
        f"INSERT INTO patient_contexts (id,facility_id,user_id,patient_id,context_kind,label) "
        f"VALUES (gen_random_uuid(),'{rust_read.FACILITY}','{rust_read.ACTOR}','{patient}',"
        "'assigned','Benchmark care assignment') ON CONFLICT DO NOTHING;",
    )


def prepare(ctx):
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = {name: pool.submit(provision, ctx, name) for name in ARMS}
        return {name: future.result() for name, future in futures.items()}


def pharmacy_queue(ctx, fixtures):
    """Prepare four open, synthetic medication supplies in each facility."""
    from datetime import datetime, timedelta, timezone

    first = datetime.now(timezone.utc) + timedelta(hours=1)
    row = ctx.sql(
        "rust",
        f"SELECT id,patient_id FROM admission_cases WHERE facility_id='{rust_read.FACILITY}' "
        "AND status='admitted' ORDER BY id LIMIT 1",
    )
    admission, patient = (str(UUID(value)) for value in row.split("|"))
    ctx.sql(
        "rust",
        f"INSERT INTO patient_contexts(id,facility_id,user_id,patient_id,context_kind,label) "
        f"VALUES(gen_random_uuid(),'{rust_read.FACILITY}','{rust_read.ACTOR}','{patient}',"
        "'assigned','Benchmark ward assignment') ON CONFLICT DO NOTHING",
    )
    item, unit = ctx.sql(
        "rust",
        f"SELECT id,unit FROM inventory_items WHERE facility_id='{rust_read.FACILITY}' "
        "AND is_active AND NOT controlled AND item_type='medication' ORDER BY id LIMIT 1",
    ).split("|")
    for i in range(4):
        label = f"Synthetic benchmark supply {i}"
        status, body = ctx.http(
            "rust",
            "POST",
            f"/api/v2/patients/{patient}/clinical/prescriptions",
            fixtures["rust"][2],
            {
                "medication_name": label,
                "dose": "Synthetic unit",
                "route": "oral",
                "frequency": "daily",
                "inventory_item_id": str(UUID(item)),
                "scheduled_stock_policy": {"expected_stock_unit": unit, "stock_units_per_dose": 1},
                "start_date": first.date().isoformat(),
                "first_dose_at": first.isoformat(),
                "duration_days": 1,
                "reason": "Synthetic fixture",
                "instructions": "Synthetic fixture",
            },
        )
        if status not in (200, 201):
            raise RuntimeError(f"Prescription fixture returned HTTP {status}")
        ident = str(UUID(body["data"]["id"]))
        status, _ = ctx.http(
            "rust",
            "POST",
            f"/api/v2/clinical/prescriptions/{ident}/generate-mar",
            fixtures["rust"][2],
            {"admission_case_id": admission, "days": 1},
        )
        if status not in (200, 201):
            raise RuntimeError(f"Supply fixture returned HTTP {status}")
    cmd = """
import django, json,sys
django.setup()
from django.utils import timezone
from apps.users.models import PatientProfile
from apps.nursing.models import MedicationAdministration
patient=PatientProfile.objects.get(pk=sys.argv[1])
for index in range(4):
    MedicationAdministration.objects.create(patient=patient,facility=patient.facility,medication_name=f'Synthetic benchmark supply {index}',
        dosage='Synthetic unit',route='oral',frequency='daily',scheduled_time=timezone.now(),status='scheduled',is_dispensed=False)
"""
    ctx.exec("django", ["python", "-c", cmd, fixtures["django"][1]])


def add_case_lists(ctx):
    """Match the displayed admission and discharge queue sizes with synthetic cases."""
    counts = [
        int(
            ctx.sql(
                "rust", f"SELECT count(*) FROM {table} WHERE facility_id='{rust_read.FACILITY}'"
            )
        )
        for table in ("admission_cases", "discharge_cases")
    ]
    command = """
import django,sys
django.setup()
from apps.core.models import Facility
from apps.admissions.models import AdmissionCase
from apps.discharge.models import DischargeCase
from apps.users.models import PatientProfile
from apps.wards.models import Admission
from django.db import transaction
from django.utils.timezone import now
f=Facility.objects.get(code='TRIAL')
with transaction.atomic():
    for patient in PatientProfile.objects.filter(facility=f).order_by('pk')[:int(sys.argv[1])]:
        AdmissionCase.objects.get_or_create(facility=f,patient=patient,defaults={'status':AdmissionCase.Status.AWAITING_CLEARANCE})
    for admission in Admission.objects.filter(facility=f).order_by('pk')[:int(sys.argv[2])]:
        ready = now()
        DischargeCase.objects.get_or_create(facility=f,admission=admission,defaults={
            'patient_id':admission.patient_id,'medical_ready_at':ready,'billing_cutoff_at':ready})
"""
    ctx.exec("django", ["python", "-c", command, *map(str, counts)])
