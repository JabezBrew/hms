"""Exercise edge startup under the real isolated deployment lease with fake Docker and HTTPS."""
from __future__ import annotations

from io import BytesIO
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from types import SimpleNamespace

import pytest

from deployment_fixtures import copy_lease_helper

OPS = Path(__file__).resolve().parents[1]
REQUEST = "6a3e78a0-12fd-4c76-b7a9-01b498e660c3"
REASON = b"synthetic isolated review\n"
EPOCH = (OPS / "compose-v2/runtime-schema-epoch").read_bytes().strip()


class FakeHost:
    def __init__(self):
        self.config = dict(HMS_REDIS_ADDR="", HMS_BUILD_SHA="a" * 40, COMPOSE_PROJECT_NAME="hms-hospital-edge",
                           HMS_EDGE_LAN_IP="192.168.1.10", CLIENT_DOMAIN="hms.example.test",
                           HMS_FACILITY_CODE="MAIN", HMS_DEPLOYMENT_PROFILE="hospital",
                           HMS_EDGE_ONSITE_CIDRS="10.24.0.0/16,192.168.1.0/24")
        self.ids = {name: f"{i:012x}" for i, name in enumerate(
            ("db", "pgbouncer", "hms-api", "hms-worker", "frontend", "hms-migrator", "caddy", "redis"))}
        self.events = []
        self.fail = None
        self.stored_profile = None
        self.containers = b""
        self.ca_volume = False

    def verified(self, bundle, sha256, revision, redis):
        assert bundle == Path("reviewed") and sha256 == "b" * 64 and revision == "a" * 40
        self.images = {name: "sha256:" + ref.zfill(64) for name, ref in self.ids.items() if name != "redis" or redis}
        if self.fail == "image":
            del self.images["db"]
        return self.images

    def run(self, command, *, input, pass_fds, stderr, stdout, timeout, check, env):
        assert os.fstat(pass_fds[0]).st_nlink == 1 and timeout > 0 and check
        assert stderr == subprocess.DEVNULL and stdout == subprocess.PIPE
        assert REASON.decode().strip() not in " ".join(command)
        output = b""
        if command[0] == "sh":
            output = EPOCH
        elif command[0] == sys.executable:
            assert command[1].endswith("export-ca.py")
            Path(command[2]).write_bytes(b"changed" if self.fail == "rotation" else b"root")
            self.events.append("export")
        elif command[0] == "curl":
            assert command[1] == "--disable" and "--insecure" not in command
            for flag, expected in [("--noproxy", "*"), ("--resolve", "hms.example.test:443:192.168.1.10"),
                                   ("--interface", "192.168.1.10"), ("--proto", "=https")]:
                assert command[command.index(flag) + 1] == expected
            assert command[command.index("--cacert") + 1].endswith("/root.crt")
            self.events.append("https")
            output = b"404" if command[-1].endswith("/metrics") else b"200"
            if self.fail == "tls":
                output = b"302"
        elif command[:2] == ["docker", "ps"]:
            assert "label=com.docker.compose.project=hms-hospital-edge" in command
            self.events.append("quiesced")
            output = self.containers
            if self.fail == "writer":
                output = b"running hms-worker"
            elif self.fail == "stale-project":
                output = b"exited caddy"
        elif command[:3] == ["docker", "volume", "ls"]:
            if "name=hms-hospital-edge_caddy_data" in command:
                if self.fail == "lookup":
                    raise subprocess.CalledProcessError(1, command)
                if self.ca_volume:
                    output = b"hms-hospital-edge_caddy_data"
                if self.fail == "ambiguous":
                    output += b"\nhms-hospital-edge_caddy_data_old"
            else:
                assert "name=hms-hospital-edge_" in command
                if self.fail == "orphan-volume":
                    output = b"hms-hospital-edge_caddy_data"
        elif command[:3] == ["docker", "volume", "inspect"]:
            name = command[-1].removeprefix("hms-hospital-edge_")
            assert name in ("postgres_data", "caddy_data")
            output = b"" if self.fail == name else f"hms-hospital-edge {name}".encode()
        elif command[:2] == ["docker", "run"]:
            assert command[command.index("--network") + 1] == "none"
            assert "--pull=never" in command and "--read-only" in command
            assert "readonly,volume-nocopy" in command[command.index("--mount") + 1]
            assert self.images["caddy"] in command and "cat root.key" not in command[-1]
            if "ls -A /data" in command[-1]:
                assert self.ca_volume
                self.events.append("check-empty-ca")
                if self.fail in ("retained", "unreadable"):
                    raise subprocess.CalledProcessError(1, command)
                output = b"empty" if self.fail != "unconfirmed" else b""
            else:
                output = b"root" if self.fail != "missing" else b""
        elif command[:2] == ["docker", "inspect"]:
            service = next(name for name, ref in self.ids.items() if command[-1] == ref)
            status = "unhealthy" if service == self.fail else "healthy"
            proxy = "" if self.fail == "proxy" else "172.30.241.2"
            output = f"{self.images[service]} running {status} {proxy}".encode()
        else:
            assert command[:3] == ["docker", "compose", "-f"]
            pins = json.loads(Path(command[3]).read_bytes())["services"]
            assert pins["hms-migrator"].pop("environment") == {"HMS_BOOTSTRAP_ADMIN_PASSWORD": ""}
            assert pins == {name: {"image": image, "pull_policy": "never"} for name, image in self.images.items()}
            action, *args = command[4:]
            if action in ("up", "run"):
                assert args[args.index("--pull") + 1] == "never" and "--no-deps" in args
            if action == "run":
                assert args[:5] == ["--rm", "--no-deps", "--pull", "never", "-T"]
                index = args.index("hms-migrator")
                assert args[index + 1] == "hms-migrator"
                step, *options = args[index + 2:]
                if step == "configure-network":
                    assert input == REASON
                    assert options == [
                        "--facility-code", "MAIN", "--onsite-cidr", "10.24.0.0/16",
                        "--onsite-cidr", "192.168.1.0/24", "--offsite-mode", "deny",
                        "--expected-version", "0", "--request-id", REQUEST, "--reason-stdin",
                    ]
                    if self.fail == "cas":
                        raise subprocess.CalledProcessError(1, command, output=REASON, stderr=REASON)
                elif step == "schema-compatibility":
                    output = b"0" if self.empty else EPOCH
                    if self.fail == "schema" and not self.empty:
                        output = b"123"
                elif step == "provision-edge":
                    assert self.empty and args[5:index] == [
                        "-e", "HMS_PROVISION_BASELINE=true", "-e", "HMS_BOOTSTRAP_ADMIN_PASSWORD"]
                    self.empty = False
                else:
                    assert step == "check-db"
                self.events.append(step)
            elif action == "exec":
                assert "default_transaction_read_only=on" in " ".join(args)
                if b"pg_class" not in input:
                    assert b"hospital_edge.provisioned" in input
                    assert b"deployment_profile = :'profile'" in input
                    assert "profile=" + self.config["HMS_DEPLOYMENT_PROFILE"] in args
                if b"pg_class" in input:
                    step = "blank"
                elif b"facility_network_policies" in input:
                    step = "policy"
                    assert b"p.offsite_mode = 'deny'" in input and b"p.version = 1" in input
                    assert f"initial={int('configure-network' in self.events)}" in args
                else:
                    step = "owner"
                    assert b"count(*) FROM users" in input and b"NOT EXISTS (SELECT 1 FROM patients)" in input
                self.events.append(step)
                output = b"f" if self.fail == step else b"t"
                if step != "blank" and self.stored_profile and "profile=" + self.stored_profile not in args:
                    output = b"f"
            elif action == "ps":
                output = self.ids[args[-1]].encode()
            elif action == "up":
                assert "--wait" in args and "--no-build" in args
                self.events.extend(args[args.index("never") + 1:])
            elif action == "stop":
                assert set(args[2:]) == {"hms-api", "hms-worker", "frontend", "caddy"}
                self.events.append("stop")
            else:
                assert action == "config" and args == ["-q"]
        return SimpleNamespace(stdout=output)


@pytest.fixture
def host(tmp_path, monkeypatch, capsys):
    runtime = FakeHost()
    copy_lease_helper(tmp_path, tmp_path / "private/deploy.lock")
    kit = tmp_path / "ops/hospital-edge"
    kit.mkdir()
    script = shutil.copy(OPS / "hospital-edge/start.py", kit)
    monkeypatch.setitem(sys.modules, "offline", SimpleNamespace(
        VerificationError=RuntimeError, verify_installed=runtime.verified))
    monkeypatch.setitem(sys.modules, "edge_config", SimpleNamespace(
        ConfigError=ValueError, load_config=lambda path: runtime.config, compose_env=lambda settings: {},
        compose_command=lambda settings, pins: ["docker", "compose", "-f", str(pins)]))
    module = runpy.run_path(script)
    monkeypatch.setattr(subprocess, "run", runtime.run)

    def start(*flags, reason=REASON, empty=False):
        runtime.empty = empty
        monkeypatch.setattr(sys, "stdin", SimpleNamespace(buffer=BytesIO(reason)))
        previous = os.umask(0o077)
        try:
            result = module["main"](["--bundle", "reviewed", "--sha256", "b" * 64, *flags])
        finally:
            os.umask(previous)
        stdout, stderr = capsys.readouterr()
        for sensitive in (REASON.decode().strip(), REQUEST, runtime.config["CLIENT_DOMAIN"], "192.168.1."):
            assert sensitive not in stdout + stderr
        return result

    runtime.start = start
    return runtime


@pytest.mark.parametrize("profile", ["clinic", "hospital"])
def test_new_install_only_provisions_an_empty_database_then_checks_active_policy_before_writers(host, profile):
    host.config["HMS_DEPLOYMENT_PROFILE"] = profile
    assert host.start("--bootstrap", "--request-id", REQUEST, empty=True) == 0
    assert host.events == [
        "quiesced", "db", "pgbouncer", "check-db", "schema-compatibility", "blank", "quiesced",
        "provision-edge", "schema-compatibility", "owner", "configure-network", "policy",
        "hms-api", "hms-worker", "frontend", "caddy", "export", "https", "https", "https",
    ]


@pytest.mark.parametrize("profile", ["clinic", "hospital"])
def test_subsequent_start_with_opt_in_redis_never_provisions_or_writes_policy(host, profile):
    host.config["HMS_DEPLOYMENT_PROFILE"] = profile
    host.config["HMS_REDIS_ADDR"] = "redis:6379"
    assert host.start() == 0
    assert host.events[1:7] == ["db", "pgbouncer", "redis", "check-db", "schema-compatibility", "policy"]
    assert "provision-edge" not in host.events and "configure-network" not in host.events


@pytest.mark.parametrize("configured,stored", [("clinic", "hospital"), ("hospital", "clinic")])
def test_restart_refuses_changed_site_profile_before_exposing_api(host, configured, stored):
    host.config["HMS_DEPLOYMENT_PROFILE"] = configured
    host.stored_profile = stored
    assert host.start() != 0
    assert "policy" in host.events
    assert not {"provision-edge", "configure-network", "hms-api", "hms-worker", "caddy"} & set(host.events)


@pytest.mark.parametrize("failure", ["image", "writer", "stale-project", "orphan-volume", "blank", "schema", "owner", "cas", "policy"])
def test_bootstrap_refusals_keep_ingress_and_writers_down(host, failure):
    host.fail = failure
    assert host.start("--bootstrap", "--request-id", REQUEST, empty=True) != 0
    assert "hms-api" not in host.events and "caddy" not in host.events
    if failure in ("image", "writer", "stale-project", "orphan-volume", "blank"):
        assert "provision-edge" not in host.events


def test_existing_schema_refuses_bootstrap(host):
    assert host.start("--bootstrap", "--request-id", REQUEST) != 0
    assert "provision-edge" not in host.events and "configure-network" not in host.events


def test_policy_retry_checks_actual_policy_even_if_migrator_returns_an_old_receipt(host):
    host.fail = "policy"
    assert host.start("--retry-network", "--request-id", REQUEST) != 0
    assert host.events[-2:] == ["configure-network", "policy"]
    assert "provision-edge" not in host.events


@pytest.mark.parametrize("failure", ["hms-worker", "proxy", "tls", "rotation"])
def test_unhealthy_services_proxy_or_https_trigger_writer_and_ingress_stop(host, failure):
    host.fail = failure
    assert host.start() != 0
    assert host.events[-2:] == ["stop", "quiesced"]


@pytest.mark.parametrize("args, reason", [
    (["--bootstrap"], REASON), (["--request-id", REQUEST], REASON),
    (["--bootstrap", "--request-id", "0" * 32], REASON), (["--bootstrap", "--request-id", REQUEST], b" "),
    (["--bootstrap", "--request-id", REQUEST], b"x" * 1001),
])
def test_invalid_policy_input_refused_before_deployment(host, args, reason):
    assert host.start(*args, reason=reason) != 0
    assert not host.events


@pytest.mark.parametrize("volume", ["postgres_data", "caddy_data", "missing"])
def test_restart_rejects_unconfirmed_volumes_before_creating_services(host, volume):
    host.fail = volume
    assert host.start() != 0
    assert host.events == ["quiesced"]


@pytest.mark.parametrize("container", [b"exited orphan", b"exited ", b"running orphan"])
def test_unrecognized_project_containers_refused_before_restart(host, container):
    host.containers = container
    assert host.start() != 0
    assert host.events == ["quiesced"]


@pytest.mark.parametrize("service", [b"hms-api", b"hms-worker", b"frontend", b"caddy"])
def test_stopped_application_or_proxy_requires_plain_start(host, service):
    host.containers = b"running db\nexited " + service
    assert host.start("--retry-network", "--request-id", REQUEST) != 0
    assert host.events == ["quiesced"]
    assert host.start() == 0
    assert "configure-network" not in host.events


@pytest.mark.parametrize("present", [False, True])
def test_initial_retry_allows_absent_or_confirmed_empty_ca_volume(host, present):
    host.ca_volume = present
    host.containers = b"running db\nexited pgbouncer"
    assert host.start("--retry-network", "--request-id", REQUEST) == 0
    assert ("check-empty-ca" in host.events) == present
    assert host.events.count("configure-network") == 1
    assert "provision-edge" not in host.events


@pytest.mark.parametrize("failure", ["lookup", "ambiguous", "caddy_data", "retained", "unreadable", "unconfirmed"])
def test_policy_retry_refuses_existing_or_unconfirmed_authority(host, failure):
    host.ca_volume = True
    host.fail = failure
    assert host.start("--retry-network", "--request-id", REQUEST) != 0
    assert "db" not in host.events and "configure-network" not in host.events
