#!/usr/bin/env python3
"""Run both browser journeys against freshly provisioned, disposable local Rust installations.

Use the project browser guard. Build hms-api and hms-migrator in the same
guarded Rust test pass first. No existing database or live URL is accepted.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote
import http.client
import uuid


ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
OWNER = "20000000-0000-0000-0000-000000000001"  # OWNER_USER_ID in the isolated hms_local fixture
PG = ["-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-w"]


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def checked(stage, args, env, *, stdin=None):
    result = subprocess.run(args, env=env, input=stdin, capture_output=True, timeout=120)
    if result.returncode:
        # Neither PostgreSQL nor a failing provisioner may print connection details.
        raise RuntimeError(f"{stage} failed (status {result.returncode})")


def wait_ready(api, api_port):
    for _ in range(160):
        if api.poll() is not None:
            raise RuntimeError("The isolated Rust API exited before it was ready")
        client = http.client.HTTPConnection("127.0.0.1", api_port, timeout=1)
        try:
            client.request("GET", "/api/v2/health/ready")
            if client.getresponse().status == 200 and api.poll() is None:
                return
        except OSError:
            pass
        finally:
            client.close()
        time.sleep(0.15)
    raise RuntimeError("The isolated Rust API did not become ready")


def journey(binaries, profile, mfa, roles):
    base = {key: os.environ[key] for key in
            ("PATH", "HOME", "LANG", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH") if key in os.environ}
    password = os.environ.get("HMS_TEST_DATABASE_PASSWORD") or os.environ.get("PGPASSWORD") or "postgres"
    pg_env = dict(base, PGPASSWORD=password)
    db = "hms_v2_test_browser_" + uuid.uuid4().hex
    api_port, web_port = port(), port()
    while web_port == api_port:
        web_port = port()
    email = "owner@hms.local"
    secret = secrets.token_hex(24)
    migrator = binaries / "hms-migrator"
    facility = "NORTH" if profile == "clinic" else "SOUTH"
    config = dict(base, HMS_ENV="test", HMS_FACILITY_CODE=facility, HMS_DEPLOYMENT_PROFILE=profile,
                  HMS_DATABASE_URL=f"postgres://postgres:{quote(password, safe='')}@127.0.0.1:5432/{db}",
                  HMS_WEBAUTHN_RP_ID="localhost", HMS_WEBAUTHN_RP_ORIGIN=f"http://localhost:{web_port}",
                  HMS_PROVISION_BASELINE="true", HMS_SEED_DEMO_DATA="false")
    print(f"{profile}: preparing an isolated facility", flush=True)
    checked("creating a test database", ["createdb", *PG, "--maintenance-db=postgres", db], pg_env)
    try:
        # Give the synthetic operator a random password before provisioning the
        # local fixture. Fixture replay never resets an existing password.
        checked("migrations and baseline", [migrator], dict(config,
                HMS_BOOTSTRAP_ADMIN_EMAIL=email, HMS_BOOTSTRAP_ADMIN_PASSWORD=secret))
        checked("local network setup", [migrator, "configure-network", "--facility-code", facility,
                "--onsite-cidr", "127.0.0.1/32", "--offsite-mode", "deny", "--expected-version", "0",
                "--request-id", str(uuid.uuid4()), "--reason-stdin"], config,
                stdin=b"Isolated loopback browser fixture")
        if roles:
            from facility_role_accounts import create_role_accounts
            accounts = create_role_accounts(db, pg_env, profile)
        else:
            # Explicit clinical visibility for the synthetic clinician. Existing
            # patient context, service and request checks are still required.
            checked("synthetic clinician fixture", ["psql", *PG, "-X", "-v", "ON_ERROR_STOP=1", "-d", db],
                    pg_env, stdin=("INSERT INTO user_patient_visibility(user_id, visibility) "
                                   f"VALUES ('{OWNER}', 'full_clinical') ON CONFLICT DO NOTHING;").encode())
        with tempfile.TemporaryDirectory(prefix="hms-browser-") as directory:
            factor = Path(directory).resolve() / "factor"
            if mfa:
                checked("one-time test enrollment", [migrator, "bootstrap-factor", "--facility-code", facility,
                        "--user-id", OWNER, "--identity-checked", "--token-file", str(factor)], config)
            api = subprocess.Popen([binaries / "hms-api"], stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   env=dict(config, HMS_API_LISTEN_ADDR=f"127.0.0.1:{api_port}",
                                            HMS_JWT_SECRET=secrets.token_hex(64), HMS_COOKIE_SECURE="false"))
            try:
                wait_ready(api, api_port)
                print(f"{profile}: API ready, running browser workflow", flush=True)
                browser = dict(base, HMS_E2E_ISOLATED="1", HMS_E2E_PROFILE=profile,
                               HMS_E2E_API_PORT=str(api_port), HMS_E2E_WEB_PORT=str(web_port))
                if roles:
                    result = subprocess.run(["node", "scripts/facility-role-journey.mjs"], cwd=FRONTEND,
                                            env=browser, input=json.dumps(accounts).encode(), timeout=360)
                else:
                    browser.update(E2E_ADMIN_EMAIL=email, E2E_ADMIN_PASSWORD=secret,
                                   HMS_E2E_FACTOR_FILE=str(factor) if mfa else "", HMS_E2E_FACILITY_CODE=facility)
                    result = subprocess.run(["node", "scripts/facility-journey.mjs"], cwd=FRONTEND,
                                            env=browser, timeout=240)
                if result.returncode:
                    raise RuntimeError("browser workflow did not complete")
            finally:
                if api.poll() is None:
                    api.terminate()
                try:
                    api.wait(timeout=12)
                except subprocess.TimeoutExpired:
                    api.kill()
                    api.wait()
    finally:
        checked("isolated database cleanup", ["dropdb", *PG, "--maintenance-db=postgres", "--force", db], pg_env)
        print(f"{profile}: isolated database removed", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-dir", type=Path, required=True)
    parser.add_argument("--mfa", action="store_true", help="Require enrollment and assertion for an MFA-enabled API build")
    parser.add_argument("--profile", choices=("clinic", "hospital", "both"), default="both")
    parser.add_argument("--roles", action="store_true", help="Verify eight independent password-only staff accounts")
    options = parser.parse_args()
    if options.roles and options.mfa:
        parser.error("The staff role journey requires the password-only test build")
    binaries = options.target_dir.resolve(strict=True) / "debug"
    for path in [binaries / "hms-api", binaries / "hms-migrator",
                 FRONTEND / "dist/index.html", FRONTEND / ("scripts/facility-role-journey.mjs" if options.roles else "scripts/facility-journey.mjs")]:
        if not path.is_file():
            parser.error(f"Missing {path.name}. Build the current frontend and guarded Rust binaries first.")
    if "HMS_TEST_DATABASE_URL" in os.environ:
        parser.error("Existing test databases are not accepted.")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    failures = 0
    for profile in (("clinic", "hospital") if options.profile == "both" else (options.profile,)):
        try:
            journey(binaries, profile, options.mfa, options.roles)
        except (OSError, subprocess.TimeoutExpired):
            print(f"{profile}: process unavailable or timed out", file=sys.stderr)
            failures += 1
        except RuntimeError as error:
            print(f"{profile}: {error}", file=sys.stderr)
            failures += 1
    return int(failures > 0)


if __name__ == "__main__":
    sys.exit(main())
