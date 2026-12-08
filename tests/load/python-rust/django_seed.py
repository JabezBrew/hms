"""Populate only the isolated comparison database. Seed credentials arrive on stdin."""
import json
import sys
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

import django

django.setup()
from django.db import connection, transaction
from django.utils import timezone as django_time

from apps.core.models import Facility, SiteNetwork
from apps.core.security import check_lab_access
from apps.encounters.models import Encounter
from apps.laboratory.models import LabOrder, LabOrderTest, LabTestCatalog
from apps.users.mfa import encrypt_secret
from apps.users.models import PatientProfile, PractitionerProfile, Staff, User, UserMFAProfile


def populate(code, indices, fixture):
    facility = Facility.objects.create(code=code, name=f"Synthetic {code}", address="Synthetic", city="Synthetic")
    is_home = code == "TRIAL"
    email = fixture["email"] if is_home else "foreign-doctor@trial.invalid"
    doctor = User.objects.create_user(username=code+"-doctor", email=email,
                                      password=fixture["password"] if is_home else None,
                                      first_name="Synthetic", last_name="Doctor",
                                      user_type="doctor", primary_facility=facility)
    doctor.facilities.add(facility)
    staff = Staff.objects.create(user=doctor, primary_facility=facility, employee_id=code+"-doctor",
                                 department="Trial", position="Doctor", hire_date=date(2025, 1, 1))
    provider = PractitionerProfile.objects.create(staff=staff, license_number=code+"-license",
                                                  specialization="General", qualification="Synthetic")
    if is_home:
        UserMFAProfile.objects.update_or_create(user=doctor, defaults={
            "totp_secret_encrypted": encrypt_secret(fixture["totp_secret"]),
            "totp_confirmed_at": django_time.now(),
        })
    user = User.objects.create_user(username=code+"-patient", email=code.lower()+"-patient@trial.invalid",
                                    user_type="patient", primary_facility=facility,
                                    first_name="Synthetic", last_name="Patient")
    patient = PatientProfile.objects.create(user=user, facility=facility, medical_record_number=code+"-synthetic")
    Encounter.objects.create(facility=facility, patient=patient, practitioner=provider,
                             encounter_type="outpatient", status="in-progress", created_by=doctor)
    check_lab_access(doctor, patient)
    catalog = LabTestCatalog.objects.create(facility=facility, code="TRIAL", name="Synthetic test",
                                             short_name="Synthetic", category="other", specimen_type="blood",
                                             unit="unit", tat_hours=2, price=1)
    base = datetime(2025, 1, 1, tzinfo=timezone.utc)
    orders = [LabOrder(id=UUID(int=i), order_number=f"TRIAL-{i:04}", facility=facility, patient=patient,
                       ordering_provider=provider, status="ordered", priority="routine",
                       ordered_at=base+timedelta(seconds=i)) for i in indices]
    LabOrder.objects.bulk_create(orders)
    # auto_now_add sets the timestamp in bulk_create. Restore the shared deterministic ordering.
    for row in orders:
        row.created_at = row.ordered_at
    LabOrder.objects.bulk_update(orders, ["created_at"])
    LabOrderTest.objects.bulk_create([LabOrderTest(order=row, test=catalog, facility=facility) for row in orders])


if __name__ == "__main__":
    fixture = json.load(sys.stdin)
    with connection.cursor() as cursor:
        cursor.execute("SELECT current_database()")
        if cursor.fetchone() != ("django_trial",) or connection.settings_dict["HOST"] != "db":
            raise RuntimeError("Unexpected fixture database")
    with transaction.atomic():
        populate("TRIAL", range(1, 401), fixture)
        populate("TRIALF", [401], fixture)
        for cidr in ("127.0.0.1/32", "172.30.189.0/24"):
            SiteNetwork.objects.get_or_create(cidr=cidr, defaults={"name": "Synthetic trial client"})
