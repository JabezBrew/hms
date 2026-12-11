"""Disposable PostgreSQL fixture and real password logins for the lab-order trial."""

from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
from urllib.parse import quote, urlsplit
from uuid import uuid4


class FixtureError(RuntimeError):
    pass


def _run(label, args, env, *, stdin=None, timeout=30):
    try:
        result = subprocess.run(
            args, env=env, input=stdin, capture_output=True, text=True, timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise FixtureError(f"{label} timed out") from None
    if result.returncode:
        # Never relay DB names, DSNs, clinical rows or login material from child output.
        state = re.search(r"(?:ERROR|FATAL):\s+([0-9A-Z]{5})\b", result.stderr)
        suffix = f" (SQLSTATE {state[1]})" if state else ""
        raise FixtureError(f"{label} exited {result.returncode}{suffix}")
    return result.stdout.strip()


def _login(origin, email, password, facility):
    url = urlsplit(origin)
    if (url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port
            or url.username or url.password or url.path not in ("", "/") or url.query or url.fragment):
        raise FixtureError("the login origin must be a literal loopback HTTP origin")
    client = http.client.HTTPConnection(url.hostname, url.port, timeout=20)
    try:
        client.request("POST", "/api/v2/auth/login",
                       json.dumps({"email": email, "password": password, "facility_code": facility}),
                       {"Content-Type": "application/json"})
        reply = client.getresponse()
        body = reply.read(128 * 1024)
        return reply.status, json.loads(body).get("data", {})
    finally:
        client.close()


class Dataset:
    def __init__(self, migrator):
        self.migrator = str(Path(migrator).resolve(strict=True))
        self.host = os.environ.get("PGHOST", "127.0.0.1")
        self.port = os.environ.get("PGPORT", "5432")
        self.user = os.environ.get("PGUSER", "postgres")
        password = os.environ.get("PGPASSWORD") or os.environ.get("HMS_TEST_DATABASE_PASSWORD")
        if self.host != "127.0.0.1" or not self.port.isdecimal() or not 1 <= int(self.port) <= 65535:
            raise FixtureError("supply the local Compose PostgreSQL TCP endpoint")
        if not self.user or not password:
            raise FixtureError("supply PGUSER and PGPASSWORD for the isolated Compose service")
        self.database = "hms_v2_test_go_lab_" + uuid4().hex
        self.reader = "go_lab_reader_" + uuid4().hex
        self.reader_created = False
        self.connection_args = ["-w", "-h", self.host, "-p", self.port, "-U", self.user]
        base = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL") if k in os.environ}
        self.pg_env = {**base, "PGPASSWORD": password, "PGCONNECT_TIMEOUT": "5"}
        self.facility = str(uuid4())
        self.foreign_facility = str(uuid4())
        self.password = secrets.token_urlsafe(32) + "aA7!"
        self.owner_email = "synthetic-bootstrap@trial.invalid"
        dsn = (f"postgres://{quote(self.user, safe='')}:{quote(password, safe='')}"
               f"@{self.host}:{self.port}/{self.database}")
        self.runtime_env = {
            **base, "HMS_ENV": "development", "HMS_DATABASE_URL": dsn,
            "HMS_FACILITY_ID": self.facility, "HMS_FACILITY_CODE": "GOLAB",
            "HMS_DEPLOYMENT_PROFILE": "hospital", "HMS_COOKIE_SECURE": "false",
            "HMS_JWT_SECRET": secrets.token_urlsafe(64), "HMS_DATABASE_MAX_CONNECTIONS": "8",
            "HMS_AUTO_MIGRATE": "false", "HMS_PROVISION_BASELINE": "false",
            "HMS_SEARCH_INDEX_REBUILD_ON_START": "false", "HMS_ACCOUNT_SETUP_DELIVERY_MODE": "disabled",
        }

    def sql(self, query, *, admin=False):
        database = "postgres" if admin else self.database
        return _run("fixture SQL", ["psql", *self.connection_args, "-d", database, "-XAtq",
                                    "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate"],
                    self.pg_env, stdin=query)

    def oid(self):
        return self.sql(f"SELECT oid FROM pg_database WHERE datname='{self.database}'", admin=True)

    def seed(self):
        setup = {
            **self.runtime_env, "HMS_BOOTSTRAP_ADMIN_PASSWORD": self.password,
            "HMS_BOOTSTRAP_ADMIN_EMAIL": self.owner_email, "HMS_PROVISION_BASELINE": "true",
            "HMS_PERF_SEED_SCALE": "small", "HMS_SEARCH_INDEX_REBUILD": "false",
        }
        _run("HMS migrator and small performance seed", [self.migrator], setup, timeout=240)
        self.actors = {role: str(uuid4()) for role in ("allowed", "denied", "foreign")}
        foreign_patient = str(uuid4())
        self.foreign_order_id = str(uuid4())
        self.sql(f"""
            BEGIN;
            INSERT INTO facilities (id,code,name,deployment_profile)
                VALUES ('{self.foreign_facility}','GOLABF','Synthetic other facility','hospital');
            INSERT INTO patients (id,facility_id,patient_code,first_name,last_name,date_of_birth,sex,status)
                VALUES ('{foreign_patient}','{self.foreign_facility}','SYN-OTHER','Synthetic','Fixture',
                        DATE '2000-01-01','unknown','active');
            INSERT INTO lab_orders (id,facility_id,patient_id,priority,status)
                VALUES ('{self.foreign_order_id}','{self.foreign_facility}','{foreign_patient}','routine','ordered');
            COMMIT;
        """)
        for name, user_id in self.actors.items():
            facility = self.foreign_facility if name == "foreign" else self.facility
            # Start ordinary, nonprivileged test users with a randomized, migrated Argon2 hash.
            self.sql(f"""
                BEGIN;
                INSERT INTO users (id,facility_id,email,display_name,password_hash)
                    SELECT '{user_id}','{facility}','{name}@trial.invalid','Synthetic trial user',password_hash
                      FROM users WHERE facility_id='{self.facility}' AND email='{self.owner_email}';
                INSERT INTO user_features (user_id,feature_key) VALUES ('{user_id}','laboratory');
                INSERT INTO user_patient_visibility (user_id,visibility) VALUES ('{user_id}','demographics');
                INSERT INTO user_permissions (user_id,permission_code) VALUES ('{user_id}','patient.demographics.view');
                COMMIT;
            """)
            if name != "denied":
                self.sql(f"INSERT INTO user_permissions (user_id,permission_code) "
                         f"VALUES ('{user_id}','laboratory.order.manage')")
        # One ordinary viewer owns a pending result. The other seeded pending results are independent.
        updated = self.sql(f"""
            WITH target AS (SELECT id FROM lab_results WHERE facility_id='{self.facility}'
                AND verified_at IS NULL ORDER BY entered_at DESC, id DESC LIMIT 1)
            UPDATE lab_results SET entered_by_user_id='{self.actors["allowed"]}'
                FROM target WHERE lab_results.id=target.id RETURNING lab_results.order_id;
        """)
        if not updated:
            raise FixtureError("the performance seed did not create a pending laboratory result")
        self.own_entry_order_id = updated
        reader_password = secrets.token_hex(24)
        self.sql(f"""
            BEGIN;
            CREATE ROLE {self.reader} LOGIN PASSWORD '{reader_password}';
            GRANT USAGE ON SCHEMA public TO {self.reader};
            GRANT SELECT ON lab_orders, lab_order_tests, lab_tests, lab_results,
                            lab_specimens, patients TO {self.reader};
            ALTER ROLE {self.reader} SET default_transaction_read_only=on;
            COMMIT;
        """)
        self.reader_created = True
        self.reader_dsn = (f"postgres://{self.reader}:{reader_password}"
                           f"@{self.host}:{self.port}/{self.database}")
        _run("loopback network policy", [self.migrator, "configure-network", "--facility-code", "GOLAB",
             "--onsite-cidr", "127.0.0.1/32", "--offsite-mode", "deny", "--expected-version", "0",
             "--request-id", str(uuid4()), "--reason-stdin"], self.runtime_env,
             stdin="Local synthetic language comparison.\n")
        self.sql("ANALYZE")
        self.allowed_order_ids = set(self.sql(f"SELECT id FROM lab_orders WHERE facility_id='{self.facility}'").splitlines())
        self.order_count = len(self.allowed_order_ids)
        self.foreign_order_count = int(self.sql(f"SELECT count(*) FROM lab_orders WHERE facility_id='{self.foreign_facility}'"))
        if self.order_count != 400 or self.foreign_order_count != 1 or updated not in self.allowed_order_ids:
            raise FixtureError("unexpected synthetic laboratory seed population")

    def login(self, origin):
        tokens = {}
        for name, user_id in self.actors.items():
            facility = "GOLABF" if name == "foreign" else "GOLAB"
            status, data = _login(origin, name + "@trial.invalid", self.password, facility)
            if name == "foreign":
                if status != 401:
                    raise FixtureError("Rust did not refuse foreign-facility login")
                continue
            user = data.get("user", {})
            if (status != 200 or not data.get("access_token") or user.get("id") != user_id
                    or user.get("facility_id") != self.facility or user.get("password_change_required") is not False):
                raise FixtureError(f"ordinary {name} Rust login did not match the synthetic account")
            if (("laboratory.order.manage" in user["permissions"]) != (name == "allowed")
                    or "laboratory" not in user["features"] or "demographics" not in user["patient_visibility"]):
                raise FixtureError(f"unexpected {name} login scope")
            tokens[name] = data["access_token"]
        return tokens


@contextmanager
def dataset(migrator_path):
    trial = Dataset(migrator_path)
    _run("create isolated database", ["createdb", *trial.connection_args, "--template=template0", trial.database],
         trial.pg_env)
    oid = trial.oid()
    if not oid.isdecimal():
        raise FixtureError("cannot establish ownership of the created database")
    try:
        trial.seed()
        yield trial
    finally:
        if trial.oid() != oid:
            raise FixtureError("database identity changed before teardown")
        _run("drop isolated database", ["dropdb", *trial.connection_args, trial.database], trial.pg_env)
        if trial.reader_created:
            trial.sql(f"DROP ROLE {trial.reader}", admin=True)
        if trial.oid():
            raise FixtureError("isolated database still exists after teardown")
