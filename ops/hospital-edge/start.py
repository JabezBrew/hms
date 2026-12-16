#!/usr/bin/env python3
"""Start a verified hospital edge installation. Only --bootstrap migrates an empty database."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import runpy
import signal
import subprocess
import sys
import tempfile
import uuid

import offline
from edge_config import ConfigError, compose_command, compose_env, load_config

HERE = Path(__file__).resolve().parent
OPS = HERE.parent
APP = ("hms-api", "hms-worker", "frontend")
INFRA = ("db", "pgbouncer")
MIGRATOR = "hms-migrator"


class Refused(Exception):
    """Only constant, non-sensitive messages may reach the console."""


def require(condition: bool, message: str) -> None:
    if not condition:
        raise Refused(message)


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        self.print_usage(sys.stderr)
        self.exit(2, "Invalid startup arguments. Use --help for the supported options.\n")


def arguments(argv):
    parser = Arguments(description=__doc__, allow_abbrev=False)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--sha256", required=True, help="Independently approved offline manifest hash")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--bootstrap", action="store_true", help="Provision a new, empty database")
    mode.add_argument("--retry-network", action="store_true", help="Retry the original policy command only")
    parser.add_argument("--request-id", type=uuid.UUID, help="Retained non-nil review UUID. Supply reason on stdin.")
    args = parser.parse_args(argv)
    require((args.bootstrap or args.retry_network) == (args.request_id is not None),
            "Bootstrap and policy retry require a request UUID and a private review reason on stdin.")
    if args.request_id is None:
        return args, b""
    require(args.request_id.int != 0, "A non-nil request UUID is required.")
    reason = sys.stdin.buffer.read(4097)
    require(len(reason) <= 4096 and b"\0" not in reason and 1 <= len(reason.decode().strip()) <= 1000,
            "Supply a bounded UTF-8 review reason on stdin.")
    return args, reason


# The database only returns one boolean. psql quotes each supplied setting as
# a SQL literal. The sole policy writer remains hms-migrator configure-network.
EMPTY = """
SELECT NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
);
"""
FACILITY = """
SELECT (SELECT count(*) FROM facilities) = 1
   AND EXISTS (SELECT 1 FROM facilities WHERE is_active AND code = :'facility'
               AND deployment_profile = :'profile')
   AND EXISTS (SELECT 1 FROM audit_events e JOIN facilities f ON f.id = e.facility_id
               WHERE e.request_id = 'hospital_edge.provisioned' AND e.event_type = 'hospital_edge.provisioned'
                 AND e.resource_type = 'facility'
                 AND e.resource_id = f.id AND e.actor_user_id IS NULL)
   AND NOT EXISTS (SELECT 1 FROM users WHERE is_active
                   AND id = '20000000-0000-0000-0000-000000000002')
"""
BASELINE = FACILITY + """
   AND (SELECT count(*) FROM users) = 1 AND NOT EXISTS (SELECT 1 FROM patients)
   AND EXISTS (SELECT 1 FROM users WHERE is_active AND id = '20000000-0000-0000-0000-000000000001');
"""
POLICY = FACILITY + """
   AND EXISTS (
       SELECT 1 FROM facility_network_policies p JOIN facilities f ON f.id = p.facility_id
       WHERE f.code = :'facility' AND p.version > 0 AND p.offsite_mode = 'deny'
         AND (NOT :'initial'::boolean OR p.version = 1)
         AND ARRAY(SELECT unnest(p.onsite_cidrs) ORDER BY 1)
           = ARRAY(SELECT unnest(string_to_array(:'ranges', ',')::cidr[]) ORDER BY 1)
   );
"""


class Startup:
    def __init__(self, config, images, work, lease):
        self.config = config
        self.images = images
        self.work = work
        self.lease = lease
        self.env = compose_env(config)
        self.local = {k: self.env[k] for k in ("HOME", "PATH", "DOCKER_HOST") if k in self.env}
        self.retained_root = None
        self.infra = (*INFRA, "redis") if config["HMS_REDIS_ADDR"] else INFRA
        expected = {*self.infra, *APP, "caddy", MIGRATOR}
        require(set(images) == expected and all(re.fullmatch(r"sha256:[0-9a-f]{64}", i) for i in images.values()),
                "The offline images do not match the selected services.")
        pins = work / "pins.json"
        services = {s: {"image": i, "pull_policy": "never"} for s, i in images.items()}
        # Metadata probes, factor operations and policy writes do not need
        # the initial password. Pass only its variable name to provision-edge.
        services[MIGRATOR]["environment"] = {"HMS_BOOTSTRAP_ADMIN_PASSWORD": ""}
        pins.write_text(json.dumps({"services": services}))
        self.compose = compose_command(config, pins)

    def call(self, label, command, *, stdin=b"", timeout=60):
        try:
            env = self.env if command[:len(self.compose)] == self.compose else self.local
            result = subprocess.run(command, env=env, input=stdin,
                                    pass_fds=(self.lease,), stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, timeout=timeout, check=True)
        except (OSError, subprocess.SubprocessError):
            raise Refused(f"{label} failed. Review the local installation privately.") from None
        return result.stdout.strip()

    def check_quiesced(self, *, fresh=False, retry_network=False):
        rows = self.call("Project inspection", ["docker", "ps", "--all", "--filter",
                         f"label=com.docker.compose.project={self.config['COMPOSE_PROJECT_NAME']}",
                         "--format", '{{.State}} {{.Label "com.docker.compose.service"}}'])
        require(not (fresh and rows), "Bootstrap requires a new project with no existing containers.")
        for row in rows.decode().splitlines():
            state, _, service = row.partition(" ")
            require(service in self.images and (state == "exited" or (state == "running" and service in self.infra)),
                    "Quiesce application services and review unexpected project containers before starting.")
            require(not (retry_network and service in (*APP, "caddy")),
                    "Policy retry is restricted to initial setup before application or proxy startup.")

    def check_volumes(self, args):
        # Plain startup must not let Compose silently initialize a replacement
        # data volume or a new signing authority after storage loss.
        project = self.config["COMPOSE_PROJECT_NAME"]
        if args.bootstrap:
            prior = self.call("Existing volume inspection", [
                "docker", "volume", "ls", "--quiet", "--filter", f"name={project}_"])
            require(not prior, "Bootstrap requires a new project with no existing volumes.")
            return
        for name in ("postgres_data", "caddy_data"):
            if name == "caddy_data" and args.retry_network:
                volume = f"{project}_{name}"
                found = self.call("Signing authority volume lookup", [
                    "docker", "volume", "ls", "--quiet", "--filter", f"name={volume}"])
                if not found:
                    return
                require(found == volume.encode(), "Signing authority volume could not be identified.")
            labels = self.call("Persistent volume inspection", [
                "docker", "volume", "inspect", "--format",
                '{{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.volume"}}',
                f"{project}_{name}"])
            require(labels == f"{project} {name}".encode(), "Persistent volume ownership could not be confirmed.")

        probe = [
            "docker", "run", "--rm", "--pull=never", "--read-only", "--network", "none",
            "--mount", f"type=volume,src={project}_caddy_data,dst=/data,readonly,volume-nocopy",
            "--entrypoint", "/bin/sh", self.images["caddy"], "-ec"]
        if args.retry_network:
            # Compose can create a volume before Caddy starts. Accept only a confirmed empty
            # volume. The trailing dot preserves filenames consisting solely of newlines.
            empty = self.call("Unused signing authority inspection", [*probe,
                'entries=$(ls -A /data && printf .) && test "$entries" = . && printf empty'])
            require(empty == b"empty", "Policy retry requires an unused signing authority volume.")
        else:
            self.retained_root = self.call("Retained signing authority inspection", [*probe,
                "cd /data/caddy/pki/authorities/local && test -s root.key && test -s root.crt && cat root.crt"])
            require(self.retained_root, "Missing retained signing authority.")

    def up(self, *services):
        recreate = [] if services == self.infra else ["--force-recreate"]
        self.call("Service startup", [*self.compose, "up", "-d", "--wait", "--wait-timeout", "180",
                  "--no-deps", "--no-build", *recreate, "--pull", "never", *services], timeout=240)
        for service in services:
            ref = self.call("Container selection", [*self.compose, "ps", "-q", service])
            require(re.fullmatch(rb"[0-9a-f]{12,64}", ref), "Expected exactly one live container per service.")
            status = self.call("Container verification", ["docker", "inspect", "--type", "container",
                               "--format", "{{.Image}} {{.State.Status}} {{.State.Health.Status}}"
                               "{{range .NetworkSettings.Networks}} {{.IPAddress}}{{end}}", ref.decode()])
            fields = status.decode().split()
            require(fields[:3] == [self.images[service], "running", "healthy"],
                    "A service is unhealthy or running an unverified image.")
            if service == "caddy":
                require("172.30.241.2" in fields[3:], "Trusted proxy address mismatch.")

    def migrate(self, command, *options, stdin=b""):
        provision = []
        if command == "provision-edge":
            provision = ["-e", "HMS_PROVISION_BASELINE=true", "-e", "HMS_BOOTSTRAP_ADMIN_PASSWORD"]
        return self.call(f"Migrator {command}",
                         [*self.compose, "run", "--rm", "--no-deps", "--pull", "never", "-T",
                          *provision, MIGRATOR, MIGRATOR, command, *options], stdin=stdin,
                         timeout=900 if provision else 90)

    def confirm(self, query, message, *, initial=False):
        probe = self.call("Read-only database check", [
            *self.compose, "exec", "-T", "db", "sh", "-ec",
            'export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=5000"; '
            'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"',
            "psql", "-v", f"initial={int(initial)}", "-v", "facility=" + self.config["HMS_FACILITY_CODE"],
            "-v", "profile=" + self.config["HMS_DEPLOYMENT_PROFILE"],
            "-v", "ranges=" + self.config["HMS_EDGE_ONSITE_CIDRS"]], stdin=query.encode())
        require(probe == b"t", message)

    def database(self, args, reason, epoch):
        self.migrate("check-db")
        actual = self.migrate("schema-compatibility")
        if args.bootstrap:
            require(actual == b"0", "Bootstrap is restricted to an empty database.")
            self.confirm(EMPTY, "Bootstrap is restricted to an empty database.")
            self.check_quiesced()
            self.migrate("provision-edge")
            actual = self.migrate("schema-compatibility")
        require(actual == epoch, "Incompatible database. Use a reviewed migration or restore procedure.")
        if args.request_id is not None:
            self.confirm(BASELINE, "The production facility and initial administrator could not be confirmed.")
            ranges = self.config["HMS_EDGE_ONSITE_CIDRS"].split(",")
            self.migrate("configure-network", "--facility-code", self.config["HMS_FACILITY_CODE"],
                         *(arg for cidr in ranges for arg in ("--onsite-cidr", cidr)),
                         "--offsite-mode", "deny", "--expected-version", "0",
                         "--request-id", str(args.request_id), "--reason-stdin", stdin=reason)
        # An exact receipt can represent a superseded policy. Always check the
        # active row against the current private settings before exposing HTTPS.
        self.confirm(POLICY, "The active facility, accounts or network policy differ from this installation.",
                     initial=args.request_id is not None)

    def readiness(self):
        cert = self.work / "root.crt"
        self.call("Local CA verification", [sys.executable, str(HERE / "export-ca.py"), str(cert)])
        if self.retained_root is not None:
            require(cert.read_bytes().strip() == self.retained_root, "The retained signing authority changed.")
        domain, address = self.config["CLIENT_DOMAIN"], self.config["HMS_EDGE_LAN_IP"]
        for path, status in (("/api/v2/health/ready", b"200"), ("/", b"200"), ("/api/v2/metrics", b"404")):
            code = self.call("LAN HTTPS readiness", [
                "curl", "--disable", "--silent", "--noproxy", "*", "--max-time", "10",
                "--retry", "3", "--retry-all-errors", "--retry-delay", "1",
                "--interface", address, "--proto", "=https", "--cacert", str(cert), "--resolve", f"{domain}:443:{address}",
                "--output", os.devnull, "--write-out", "%{http_code}", f"https://{domain}{path}"])
            require(code == status, "Unexpected LAN HTTPS response. Check readiness and private endpoint isolation.")

    def start(self, args, reason):
        self.call("Offline Compose validation", [*self.compose, "config", "-q"])
        epoch = self.call("Release schema declaration", [
            "sh", "-ec", '. "$1/ops/schema-compatibility.sh"; epoch=$(hms_runtime_schema_epoch "$1"); '
            'test "$epoch" = "$(hms_candidate_breaking_epoch "$1")"; printf %s "$epoch"',
            "schema", str(OPS.parent)])
        require(re.fullmatch(rb"[1-9][0-9]{11}", epoch), "Missing or invalid release schema declaration.")
        self.check_quiesced(fresh=args.bootstrap, retry_network=args.retry_network)
        self.check_volumes(args)
        self.up(*self.infra)
        self.database(args, reason, epoch)
        try:
            self.up(*APP)
            self.up("caddy")
            self.readiness()
        except BaseException:
            self.call("Emergency stop of ingress and writers", [*self.compose, "stop", "--timeout", "60",
                      "caddy", *APP], timeout=180)
            self.check_quiesced()
            raise


def main(argv=None):
    os.umask(0o077)
    try:
        args, reason = arguments(argv)
        config = load_config(HERE / ".env")
        lock = runpy.run_path(str(OPS / "deploy-lease.py"))
        try:
            lease = lock["acquire_fd"]()
        except (lock["LeaseError"], OSError, subprocess.SubprocessError):
            raise Refused("The host deployment lease is unavailable or unsafe.") from None
        try:
            images = offline.verify_installed(args.bundle, args.sha256, config["HMS_BUILD_SHA"],
                                              bool(config["HMS_REDIS_ADDR"]))
            with tempfile.TemporaryDirectory(prefix="hms-edge-") as work:
                Startup(config, images, Path(work), lease).start(args, reason)
        finally:
            os.close(lease)
    except Refused as exc:
        print(exc, file=sys.stderr)
        return 1
    except (ConfigError, offline.VerificationError):
        print("Private configuration or offline release verification failed.", file=sys.stderr)
        return 1
    except (OSError, KeyError, ValueError, KeyboardInterrupt):
        print("Startup interrupted or unconfirmed. Review the local installation privately.", file=sys.stderr)
        return 1
    print("Hospital edge ready. Verified local services, facility policy, HTTPS and private metrics isolation.")
    return 0


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    signal.signal(signal.SIGHUP, signal.default_int_handler)
    raise SystemExit(main())
