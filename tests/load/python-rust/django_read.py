"""Read the real Django lab-order API using a synthetic doctor and TOTP session."""
import base64
import hashlib
import hmac
import json
import secrets
import struct
import time
from urllib.parse import urlsplit
from uuid import UUID

ACTOR_EMAIL = "trial-doctor@trial.invalid"
ORDERS = "/api/laboratory/orders/"


def env(password, secret):
    return {
        "DJANGO_SETTINGS_MODULE": "trial_settings", "DEBUG": "false",
        "SECRET_KEY": secret, "MFA_ENCRYPTION_KEY": secret,
        "DB_HOST": "db", "DB_PORT": "5432", "DB_NAME": "django_trial",
        "DB_USER": "postgres", "DB_PASSWORD": password,
        "DEFAULT_FACILITY_CODE": "TRIAL", "CONTROL_PLANE_DB_ALIAS": "default",
        "DEPLOYMENT_PROFILE": "hospital", "REDIS_URL": "redis://redis:6379/1",
        "SECURE_SSL_REDIRECT": "false", "ALLOWED_HOSTS": "127.0.0.1,localhost,django",
        "EMAIL_PROVIDER": "resend", "RESEND_API_KEY": "unused-in-disposable-trial",
        "DEFAULT_FROM_EMAIL": "trial@trial.invalid",
        "GOOGLE_APPLICATION_CREDENTIALS": "/nonexistent/benchmark-only",
        "GOOGLE_CLOUD_PROJECT": "unconfigured", "GOOGLE_HEALTHCARE_DATASET": "unconfigured",
        "GOOGLE_FHIR_STORE": "unconfigured", "GOOGLE_DICOM_STORE": "unconfigured",
        "GOOGLE_HL7V2_STORE": "unconfigured",
    }


def prepare(ctx):
    fixture = {"email": ACTOR_EMAIL, "totp_secret": base64.b32encode(secrets.token_bytes(20)).decode()}
    ctx.exec("django", ["python", "manage.py", "migrate", "--noinput", "--verbosity", "0"])
    ctx.exec("django", ["python", "/trial/tools/django_seed.py"],
             stdin=json.dumps({**fixture, "password": ctx.password}))
    fixture["actor_id"] = str(UUID(ctx.sql("django", "SELECT id FROM users_user WHERE username='TRIAL-doctor'").strip()))
    return fixture


def login(ctx, fixture):
    status, body = ctx.http("django", "POST", "/api/auth/login/", body={
        "facility_code": "TRIAL", "email": fixture["email"], "password": ctx.password,
    })
    if status != 200 or not body.get("mfa_required") or not body.get("mfa_session"):
        raise RuntimeError(f"Django trial password authentication did not return a challenge ({status})")
    counter = struct.pack(">Q", int(time.time()) // 30)
    digest = hmac.digest(base64.b32decode(fixture["totp_secret"]), counter, hashlib.sha1)
    offset = digest[-1] & 15
    number = int.from_bytes(digest[offset:offset + 4], "big") & 0x7fffffff
    status, body = ctx.http("django", "POST", "/api/auth/mfa/totp/verify/", body={
        "mfa_session": body["mfa_session"], "code": f"{number % 1000000:06d}",
    })
    if status != 200 or not body.get("access") or body.get("user", {}).get("facility_code") != "TRIAL":
        raise RuntimeError(f"Django trial TOTP did not yield the scoped access token ({status})")
    return body["access"]


def first_path():
    return ORDERS + "?page_size=20"


def next_path(body):
    if body["next"] is None:
        return None
    parsed = urlsplit(body["next"])
    if parsed.path != ORDERS:
        raise RuntimeError("Django returned an unexpected pagination route")
    return parsed.path + "?" + parsed.query


def ids(body):
    return [str(UUID(row["id"])) for row in body["results"]]
