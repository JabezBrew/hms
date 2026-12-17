"""Adapter for the HMS release API, its matching migrator, and the paired synthetic fixture."""

from urllib.parse import quote, urlencode
from uuid import UUID, uuid4

FACILITY = str(UUID(int=10001))
FOREIGN_FACILITY = str(UUID(int=10002))
ACTOR = str(UUID(int=11001))
PATIENT = str(UUID(int=12001))
FOREIGN_PATIENT = str(UUID(int=12002))
TEST = str(UUID(int=13001))
OWNER_EMAIL = "bootstrap@paired-trial.invalid"
ACTOR_EMAIL = "clinician@paired-trial.invalid"
ORDERS = "/api/v2/laboratory/orders"


def env(password, secret):
    return {
        "HMS_ENV": "production",
        "HMS_API_LISTEN_ADDR": "0.0.0.0:8080",
        "HMS_DATABASE_URL": f"postgres://postgres:{quote(password, safe='')}@db:5432/rust_trial",
        "HMS_DATABASE_MAX_CONNECTIONS": "4",
        "HMS_REDIS_ADDR": "redis:6379",
        "HMS_FACILITY_ID": FACILITY,
        "HMS_FACILITY_CODE": "TRIAL",
        "HMS_JWT_SECRET": secret,
        "HMS_DEPLOYMENT_PROFILE": "hospital",
        "HMS_COOKIE_SECURE": "true",
        "HMS_AUTO_MIGRATE": "false",
        "HMS_PROVISION_BASELINE": "false",
        "HMS_SEARCH_INDEX_REBUILD": "false",
        "HMS_SEARCH_INDEX_REBUILD_ON_START": "false",
        "HMS_WEBAUTHN_RP_ID": "paired-trial.invalid",
        "HMS_WEBAUTHN_RP_ORIGIN": "https://paired-trial.invalid",
        "HMS_ACCOUNT_SETUP_DELIVERY_MODE": "webhook",
        "HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL": "https://paired-trial.invalid/delivery",
        "HMS_PUBLIC_APP_URL": "https://paired-trial.invalid",
        "TOKIO_WORKER_THREADS": "2",
    }


def prepare(ctx):
    ctx.exec("rust", ["env", "HMS_PROVISION_BASELINE=true", f"HMS_BOOTSTRAP_ADMIN_EMAIL={OWNER_EMAIL}",
                      f"HMS_BOOTSTRAP_ADMIN_PASSWORD={ctx.password}", "hms-migrator"])
    # Only fixed adapter-owned UUIDs and synthetic constant text enter this SQL.
    ctx.sql("rust", f"""
        BEGIN;
        INSERT INTO facilities (id,code,name,deployment_profile)
            VALUES ('{FOREIGN_FACILITY}','TRIAL2','Trial other facility','hospital');
        INSERT INTO patients (id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status)
            VALUES ('{PATIENT}','{FACILITY}','TRIAL-P1','Synthetic','Patient',DATE '2000-01-01','unknown','active'),
                   ('{FOREIGN_PATIENT}','{FOREIGN_FACILITY}','TRIAL-P2','Synthetic','Patient',DATE '2000-01-01','unknown','active');
        INSERT INTO users (id,facility_id,email,display_name,password_hash)
            SELECT '{ACTOR}','{FACILITY}','{ACTOR_EMAIL}','Synthetic clinician',password_hash
              FROM users WHERE facility_id='{FACILITY}' AND email='{OWNER_EMAIL}';
        INSERT INTO user_features (user_id,feature_key) VALUES ('{ACTOR}','laboratory');
        INSERT INTO user_patient_visibility (user_id,visibility) VALUES ('{ACTOR}','demographics');
        INSERT INTO user_permissions (user_id,permission_code) VALUES
            ('{ACTOR}','patient.demographics.view'),('{ACTOR}','laboratory.order.manage');
        INSERT INTO lab_tests(id,facility_id,code,name,specimen_type)
            VALUES ('{TEST}','{FACILITY}','TRIAL-TEST','Synthetic laboratory test','blood');
        INSERT INTO lab_orders (id,facility_id,patient_id,priority,status,ordered_by_user_id,ordered_at)
            SELECT lpad(to_hex(i),32,'0')::uuid,'{FACILITY}','{PATIENT}','routine','ordered','{ACTOR}',
                   TIMESTAMPTZ '2026-01-01 00:00:00+00' + i * INTERVAL '1 second'
              FROM generate_series(1,400) i;
        INSERT INTO lab_order_tests(order_id,test_id)
            SELECT id,'{TEST}' FROM lab_orders WHERE facility_id='{FACILITY}';
        INSERT INTO lab_orders (id,facility_id,patient_id,priority,status)
            VALUES ('{UUID(int=401)}','{FOREIGN_FACILITY}','{FOREIGN_PATIENT}','routine','ordered');
        COMMIT;
        ANALYZE;
    """)
    ctx.exec("rust", ["hms-migrator", "configure-network", "--facility-code", "TRIAL",
                      "--onsite-cidr", "172.30.189.0/24", "--onsite-cidr", "127.0.0.1/32",
                      "--offsite-mode", "deny", "--expected-version", "0",
                      "--request-id", str(uuid4()), "--reason-stdin"],
             stdin="Disposable comparison network.\n")
    # environment.py pins 733d13fd, whose login DTO still requires the site code.
    return {"email": ACTOR_EMAIL, "password": ctx.password, "facility_code": "TRIAL"}


def login(ctx, fixture):
    status, body = ctx.http("rust", "POST", "/api/v2/auth/login", body=fixture)
    if status != 200:
        raise RuntimeError(f"Rust fixture login failed with HTTP {status}")
    data = body["data"]
    user = data.get("user") or {}
    if user.get("id") != ACTOR or user.get("facility_id") != FACILITY or not data.get("access_token"):
        raise RuntimeError("Rust login did not establish the scoped synthetic actor")
    return data["access_token"]


def first_path():
    return ORDERS + "?limit=20"


def next_path(body):
    page = body["page"]
    cursor = page["next_cursor"]
    if page["limit"] != 20 or bool(cursor) != page["has_next"]:
        raise ValueError("Rust returned inconsistent pagination")
    return ORDERS + "?" + urlencode({"limit": 20, "cursor": cursor}) if cursor else None


def ids(body):
    return [str(UUID(row["id"])) for row in body["data"]]
