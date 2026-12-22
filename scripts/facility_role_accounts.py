"""Provision eight distinct local accounts for test-facility-browser.py only."""

from pathlib import Path
import re
import secrets
import subprocess


_PYTHON = Path(__file__).resolve().parents[1] / "backend/.venv/bin/python"
_HASH_PASSWORDS = """
import sys
from argon2 import PasswordHasher

hasher = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1, hash_len=32)
for line in sys.stdin:
    print(hasher.hash(line.strip()))
"""


def _roles(hospital):
    # The two clinical users must be indistinguishable by permissions alone.
    clinical = ("appointment.view encounter.view encounter.manage clinical_documentation.view "
                "clinical_documentation.manage referral.manage laboratory.order.manage")
    clinical_services = "appointments encounters referrals laboratory"
    reception = "patient.create patient.update appointment.view appointment.manage"
    if hospital:
        clinical += " ward.view nursing.task.manage admission.manage"
        clinical_services += " wards admissions nursing emergency"
        reception += " admission.manage"
    return {
        "doctor": ("Medical Officer", clinical, clinical_services, "full_clinical"),
        "nurse": ("Registered Nurse", clinical, clinical_services, "full_clinical"),
        "receptionist": ("Receptionist", reception, "appointments admissions" if hospital else "appointments", ""),
        "lab_technician": ("Laboratory Technician",
                           "laboratory.order.manage laboratory.result.verify laboratory.catalog.manage",
                           "laboratory", "laboratory"),
        "pharmacist": ("Pharmacist", "pharmacy.dispense inventory.view inventory.manage controlled_substance.manage",
                       "pharmacy inventory", "prescription"),
        "store_keeper": ("Storekeeper", "inventory.view inventory.manage", "inventory", ""),
        "billing": ("Accountant", "billing.view billing.manage nhis.claim.manage", "billing nhis", "billing"),
        "admin": ("Administrator", "admin.authority.manage admin.staff.manage admin.feature_entitlements.manage",
                  "admin", ""),
    }


_SEED = r"""
BEGIN;
DO $guard$
BEGIN
  IF current_database() !~ '^hms_v2_test_browser_[0-9a-f]{{32}}$'
     OR (SELECT count(*) FROM facilities) <> 1
     OR NOT EXISTS (SELECT 1 FROM facilities WHERE is_active AND code = '{code}'
                    AND deployment_profile = '{profile}')
     OR EXISTS (SELECT 1 FROM refresh_sessions)
  THEN RAISE EXCEPTION 'Expected a newly provisioned browser database';
  END IF;
END $guard$;

CREATE TEMP TABLE role_fixture (
    user_id uuid DEFAULT gen_random_uuid(), staff_id uuid DEFAULT gen_random_uuid(),
    workspace_role text PRIMARY KEY, position text, email text, password_hash text,
    permissions text, features text, visibility text
) ON COMMIT DROP;
COPY role_fixture(workspace_role, position, email, password_hash, permissions, features, visibility) FROM STDIN;
{rows}
\.
INSERT INTO users (id, facility_id, email, display_name, password_hash)
SELECT r.user_id, f.id, r.email, 'Synthetic ' || r.position, r.password_hash
FROM role_fixture r CROSS JOIN facilities f;

INSERT INTO staff_profiles (id, facility_id, user_id, employee_id, department, position, hire_date, workspace_role)
SELECT r.staff_id, f.id, r.user_id, 'TEST-' || r.workspace_role, 'Synthetic', r.position,
       current_date, r.workspace_role
FROM role_fixture r CROSS JOIN facilities f;

INSERT INTO user_permissions (user_id, permission_code)
SELECT user_id, unnest(string_to_array(permissions, ' ')) FROM role_fixture;
INSERT INTO user_features (user_id, feature_key)
SELECT user_id, unnest(string_to_array(features, ' ')) FROM role_fixture;
INSERT INTO user_patient_visibility (user_id, visibility)
SELECT user_id, unnest(string_to_array(visibility, ' ')) FROM role_fixture;

INSERT INTO practitioner_profiles (id, facility_id, staff_id, license_number, specialization, qualification)
SELECT gen_random_uuid(), f.id, r.staff_id, 'TEST-' || r.workspace_role,
       CASE WHEN r.workspace_role = 'doctor' THEN 'General Medicine' ELSE 'General Nursing' END,
       CASE WHEN r.workspace_role = 'doctor' THEN 'MBChB' ELSE 'RN' END
FROM role_fixture r CROSS JOIN facilities f WHERE r.workspace_role IN ('doctor', 'nurse');

INSERT INTO wards (id, facility_id, code, name, status)
SELECT gen_random_uuid(), id, 'test-roles', 'Synthetic Ward', 'active'
FROM facilities WHERE deployment_profile = 'hospital';
INSERT INTO ward_staff_assignments
    (id, facility_id, ward_id, practitioner_profile_id, role_code, role_name, role_category, is_primary)
SELECT gen_random_uuid(), p.facility_id, w.id, p.id,
       CASE WHEN r.workspace_role = 'doctor' THEN 'medical_officer' ELSE 'staff_nurse' END, r.position,
       CASE WHEN r.workspace_role = 'doctor' THEN 'medical' ELSE 'nursing' END, true
FROM role_fixture r JOIN practitioner_profiles p ON p.staff_id = r.staff_id
JOIN wards w ON w.facility_id = p.facility_id AND w.code = 'test-roles';
COMMIT;
"""


def create_role_accounts(db, pg_env, profile):
    """Return login inputs for the browser's private stdin, never the console."""
    codes = {"clinic": "NORTH", "hospital": "SOUTH"}
    if profile not in codes or not re.fullmatch(r"hms_v2_test_browser_[0-9a-f]{32}", db):
        raise RuntimeError("Expected an isolated local facility fixture")
    roles = _roles(profile == "hospital")
    accounts = [{"role": role, "email": f"{role}@example.invalid", "password": secrets.token_hex(24)}
                for role in roles]
    # Run argon2-cffi in isolation. Only salted PHC strings enter PostgreSQL,
    # sent as COPY data so they are never embedded in SQL or command arguments.
    hashed = subprocess.run(
        [_PYTHON, "-I", "-c", _HASH_PASSWORDS], input="\n".join(a["password"] for a in accounts),
        env={"PATH": pg_env["PATH"]}, text=True, capture_output=True, timeout=30,
    )
    hashes = hashed.stdout.splitlines()
    if hashed.returncode or len(hashes) != len(accounts) or not all(h.startswith("$argon2id$") for h in hashes):
        raise RuntimeError("Could not prepare local credentials with argon2-cffi")
    rows = []
    for account, digest in zip(accounts, hashes):
        role = account["role"]
        title, permissions, features, visibility = roles[role]
        permissions += " auth.me.view system.deployment_capabilities.view"
        if role != "store_keeper":
            permissions += " dashboard.view notification.view"
            features += " dashboards"
        if role in {"doctor", "nurse", "receptionist", "billing", "lab_technician", "pharmacist"}:
            permissions += " patient.demographics.view"
            # Only registry users get the Patients service and its direct reads.
            if role in {"doctor", "nurse", "receptionist", "billing"}:
                features += " patients"
            visibility = ("demographics " + visibility).strip()
        rows.append("\t".join((role, title, account["email"], digest, permissions, features, visibility)))
    result = subprocess.run(
        ["psql", "-X", "-w", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres",
         "-v", "ON_ERROR_STOP=1", "-d", db],
        input=_SEED.format(code=codes[profile], profile=profile, rows="\n".join(rows)).encode(),
        env={"PATH": pg_env["PATH"], "PGPASSWORD": pg_env["PGPASSWORD"]},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30,
    )
    if result.returncode:
        raise RuntimeError("Could not prepare isolated role accounts")
    return accounts
