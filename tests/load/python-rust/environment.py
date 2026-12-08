"""Disposable, loopback-only Linux services for the paired HMS trial."""
from contextlib import closing, contextmanager
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import tempfile
import time
from uuid import uuid4

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
RUST_IMAGE = "hms-prebuilt-rust:733d13fd07f6a2bf414b7bdebc13dd9df501f36c"
DJANGO_IMAGE = "hms-python-rust-trial:deps-20261208"


class Trial:
    def __init__(self, config, name, modules):
        self.password = secrets.token_urlsafe(36) + "aA7!"
        self.secret = secrets.token_urlsafe(60)
        self.env = {name: mod.env(self.password, self.secret) for name, mod in modules.items()}
        self.name = name
        self.ports = {}
        self.compose = ["docker", "compose", "-p", name, "-f", str(config)]
        services = {
            "db": {"image": "postgres:15-alpine", "environment": {
                "POSTGRES_USER": "trial_setup", "POSTGRES_PASSWORD": self.password,
                "POSTGRES_DB": "postgres"}, "tmpfs": ["/var/lib/postgresql/data:size=768m"],
                "command": ["postgres", "-c", "shared_preload_libraries=pg_stat_statements"],
                "healthcheck": {"test": ["CMD", "pg_isready", "-U", "trial_setup", "-d", "postgres"],
                                "interval": "1s", "timeout": "3s", "retries": 45}},
            "redis": {"image": "redis:7-alpine", "command": ["redis-server", "--save", "", "--appendonly", "no"]},
        }
        for arm in modules:
            service = {"image": RUST_IMAGE if arm == "rust" else DJANGO_IMAGE, "cpus": 2,
                       "mem_limit": "1g", "entrypoint": ["sleep", "infinity"], "read_only": True,
                       "environment": self.env[arm],
                       "tmpfs": ["/tmp:size=64m", "/run:size=8m"], "logging": {"driver": "none"}}
            if arm == "django":
                service["environment"].update(PYTHONPATH="/trial/tools:/trial/src", PYTHONDONTWRITEBYTECODE="1")
                service.update(working_dir="/trial/src", user="65534:65534",
                               volumes=[f"{ROOT / 'backend' / p}:/trial/src/{p}:ro"
                                        for p in ("apps", "hms_backend", "manage.py")] +
                                       [f"{HERE}:/trial/tools:ro"])
                service["tmpfs"] += ["/trial/src/logs:mode=1777,size=32m"]
            services[arm] = service
        # Docker does not publish ports on an internal-only network. The
        # loopback proxy is the only service attached to both networks.
        self.edge_ports = {"rust": 8081, "django": 8082}
        caddyfile = config.parent / "Caddyfile"
        caddyfile.write_text("{\n admin off\n}\n" + "".join(
            f":{self.edge_ports[arm]} {{\n reverse_proxy {arm}:8080\n}}\n" for arm in modules))
        services["edge"] = {"image": "caddy:2-alpine", "networks": ["default", "ingress"],
                            "volumes": [f"{caddyfile}:/etc/caddy/Caddyfile:ro"],
                            "ports": [f"127.0.0.1::{self.edge_ports[arm]}" for arm in modules]}
        for service in services.values():
            service["logging"] = {"driver": "none"}
        config.write_text(json.dumps({"services": services, "networks": {"default": {
            "internal": True, "ipam": {"config": [{"subnet": "172.30.189.0/24"}]}}, "ingress": {}}}))
        config.chmod(0o600)

    def command(self, args, stdin=None, timeout=150):
        result = subprocess.run(args, input=stdin, capture_output=True, text=True, timeout=timeout)
        if result.returncode:
            # Error output may contain SQL, environment values or authentication material.
            diagnostic = result.stderr + "\n" + result.stdout
            known = re.findall(r'(?:ModuleNotFoundError: No module named |ImproperlyConfigured: Set the |'
                               r'column |relation |ERROR:  |Error: |error: )([^\n]{1,190})', diagnostic)
            detail = known[-2:] or [line[:200] for line in diagnostic.splitlines() if
                                     any(x in line for x in ("Error response from daemon", "Cannot connect",
                                                            "must be set", "OperationalError:", "network pool", "unhealthy"))][-2:]
            detail = [x.split("DETAIL:")[0].replace(self.password, "[redacted]").replace(self.secret, "[redacted]") for x in detail]
            detail = [re.sub(r'\S*://\S+', '[redacted]', x) for x in detail]
            raise RuntimeError(f"local command failed ({result.returncode}): {' '.join(detail)[:300]}")
        return result.stdout.strip()

    def exec(self, service, argv, stdin=None):
        return self.command(self.compose + ["exec", "-T", service, *argv], stdin)

    def sql(self, service, statement):
        database = "postgres" if service == "db" else service + "_trial"
        return self.exec("db", ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "trial_setup",
                                "-d", database], stdin=statement)

    def http(self, service, method, path, token=None, body=None):
        with closing(http.client.HTTPConnection("127.0.0.1", self.ports[service], timeout=15)) as conn:
            headers = {"Content-Type": "application/json"}
            if token:
                headers["Authorization"] = "Bearer " + token
            conn.request(method, path, body=json.dumps(body) if body is not None else None, headers=headers)
            response = conn.getresponse()
            data = response.read()
            try:
                parsed = json.loads(data)
            except (ValueError, UnicodeDecodeError):
                parsed = {}
            return response.status, parsed

    def start_api(self, service):
        cmd = (["hms-api"] if service == "rust" else
               ["gunicorn", "--bind", "0.0.0.0:8080", "--workers", "2", "--threads", "2",
                "--worker-class", "gthread", "--timeout", "30", "hms_backend.wsgi:application"])
        self.command(self.compose + ["exec", "-d", "-T", service, *cmd])
        # Readiness for this experiment is an HTTP response from the authenticated route.
        path = "/api/v2/laboratory/orders" if service == "rust" else "/api/laboratory/orders/"
        last = None
        for _ in range(120):
            try:
                last, _ = self.http(service, "GET", path)
                if last in (401, 403):
                    return
            except (OSError, http.client.HTTPException):
                pass
            time.sleep(.25)
        if last is None:
            # Retry in foreground only for a sanitized startup error from the exited process.
            self.exec(service, ["timeout", "4", *cmd])
        raise RuntimeError(f"{service} failed readiness (HTTP {last})")

    def restart(self, service):
        self.command(self.compose + ["restart", "-t", "1", service])
        self.start_api(service)

    def usage(self, service):
        stats = self.exec(service, ["sh", "-c", "cat /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/memory.current"])
        cpu = int(re.search(r"usage_usec (\d+)", stats)[1])
        return cpu, int(stats.splitlines()[-1])

    def sql_usage(self, service):
        row = self.sql("db", "SELECT coalesce(sum(calls),0),coalesce(sum(total_exec_time),0) "
                       "FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname="
                       f"'{service}_trial') AND userid=(SELECT oid FROM pg_roles WHERE rolname='postgres');")
        return [float(value) for value in row.split("|")]


@contextmanager
def environment(modules):
    def interrupted(_signal, _frame):
        raise KeyboardInterrupt
    previous = signal.signal(signal.SIGTERM, interrupted)
    try:
        with tempfile.TemporaryDirectory(prefix="hms-paired-") as tmp:
            name = "hmspaired" + uuid4().hex[:10]
            ctx = Trial(Path(tmp) / "compose.json", name, modules)
            try:
                ctx.command(ctx.compose + ["up", "--pull", "never", "-d", "--wait"])
                for arm in modules:
                    endpoint = ctx.command(ctx.compose + ["port", "edge", str(ctx.edge_ports[arm])])
                    if not re.fullmatch(r"127\.0\.0\.1:\d+", endpoint):
                        raise RuntimeError("unexpected published address")
                    ctx.ports[arm] = int(endpoint.rsplit(":", 1)[1])
                ctx.sql("db", f"CREATE ROLE postgres LOGIN PASSWORD '{ctx.password}'; CREATE EXTENSION pg_stat_statements;")
                for arm in modules:
                    ctx.sql("db", f"CREATE DATABASE {arm}_trial OWNER postgres CONNECTION LIMIT 8;")
                yield ctx
            finally:
                ctx.command(ctx.compose + ["down", "--volumes", "--remove-orphans", "-t", "1"])
                label = "label=com.docker.compose.project=" + name
                for resource in ("container", "network", "volume"):
                    flags = ["-aq"] if resource == "container" else ["-q"]
                    if ctx.command(["docker", resource, "ls", *flags, "--filter", label]):
                        raise RuntimeError("trial resource cleanup incomplete")
    finally:
        signal.signal(signal.SIGTERM, previous)
