"""Exercise the private hospital edge CLI and real Compose merge without image or daemon I/O."""
from __future__ import annotations

import hashlib
from ipaddress import IPv4Network, collapse_addresses
import json
import os
from pathlib import Path
import runpy
import shutil
import stat
import subprocess
import sys
from unittest.mock import patch
from urllib.parse import urlsplit

import pytest


OPS = Path(__file__).resolve().parents[1]
REVISION = "abc12345" * 5
DOMAIN = "hms.hospital.local"
LAN_IP = "192.168.42.10"
ONSITE = ("192.168.42.0/24", "10.91.0.0/16")
WEBHOOK = "https://setup.hospital.example/synthetic-private-hook"
requires_compose = pytest.mark.skipif(shutil.which("docker") is None, reason="Docker CLI not installed")


@pytest.fixture
def kit(tmp_path):
    # init writes next to its own script. Never read or write a checkout's private settings.
    for relative in ("compose-v2/compose.yml", "hospital-edge/edge_config.py",
                     "hospital-edge/compose.yml", "hospital-edge/Caddyfile"):
        target = tmp_path / "ops" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(OPS / relative, target)
    return tmp_path / "ops/hospital-edge"


def cli(kit, *args, accepted=True):
    result = subprocess.run(
        [sys.executable, str(kit / "edge_config.py"), *args], cwd=kit,
        env={"PATH": os.defpath}, input=WEBHOOK + "\n", text=True,
        capture_output=True, timeout=10,
    )
    output = result.stdout + result.stderr
    if "Traceback" in output or (result.returncode == 0) != accepted:
        pytest.fail("Unexpected private profile CLI result (output withheld)", pytrace=False)
    for line in (kit / ".env").read_text().splitlines():
        name, _, value = line.partition("=")
        if name.endswith(("_PASSWORD", "_SECRET", "_WEBHOOK_URL")) and value and value in output:
            pytest.fail("Private profile CLI exposed a protected value", pytrace=False)


def initialize(kit, ram, redis, configuration=None):
    cli(kit, "init", "--build-sha", REVISION, "--domain", DOMAIN, "--lan-ip", LAN_IP,
        "--onsite-cidr", ONSITE[0], "--onsite-cidr", ONSITE[1], "--webhook-ip", "192.168.42.11",
        "--facility-code", "TEST", "--facility-name", "Example Hospital",
        "--ram-gib", str(ram), *(["--redis"] if redis else []),
        *(["--configuration", configuration] if configuration else []))
    assert stat.S_IMODE((kit / ".env").stat().st_mode) == 0o600
    cli(kit, "check")


@pytest.mark.parametrize("configuration,profile", [
    (None, "hospital"), ("hospital", "hospital"), ("outpatient", "clinic"),
])
def test_initializer_maps_starting_configuration_and_preserves_existing_default(kit, configuration, profile):
    initialize(kit, 8, False, configuration)
    edge = runpy.run_path(str(kit / "edge_config.py"))
    actual = edge["load_config"](kit / ".env")["HMS_DEPLOYMENT_PROFILE"]
    assert actual == profile


@pytest.mark.parametrize("edits", [
    {"HMS_DEPLOYMENT_PROFILE": "hospital_network"},
    {"HMS_DIRECT_DATABASE_URL": "postgres://external.example.test"},
    {"COMPOSE_PROFILES": "redis-scale"},
    {"HMS_EDGE_ONSITE_CIDRS": "172.30.241.0/29,192.168.42.0/24",
     "HMS_EDGE_CADDY_CIDRS": "172.30.241.0/29 192.168.42.0/24"},
    {"HMS_EDGE_WEBHOOK_IP": "172.30.241.21"},
    {"HMS_EDGE_CADDY_CIDRS": "192.168.0.0/16"},
    {"HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL": WEBHOOK.replace("https:", "http:")},
], ids=["multi-facility", "external-listener", "profile", "bridge", "internal-delivery", "proxy-mismatch", "plaintext-delivery"])
def test_check_refuses_unsafe_edits_to_generated_profile(kit, edits):
    initialize(kit, 8, False)
    private = kit / ".env"
    lines = [line for line in private.read_text().splitlines() if line.partition("=")[0] not in edits]
    lines.extend(f"{key}={value}" for key, value in edits.items())
    private.write_text("\n".join(lines) + "\n")
    cli(kit, "check", accepted=False)


def render(kit, pins=None, *, base_only=False):
    # Exercise the same command and interpolation environment as startup, with
    # conflicting shell settings. The JSON contains credentials, so keep it in memory.
    ambient = {
        "PATH": os.environ["PATH"], "COMPOSE_PROFILES": "redis-scale",
        "HMS_DEPLOYMENT_PROFILE": "hospital_network",
        "HMS_EDGE_LAN_IP": "0.0.0.0", "HMS_REDIS_ADDR": "external.example.test:6379",
        "HMS_DIRECT_DATABASE_URL": "postgres://external.example.test",
        "HMS_SEED_DEMO_DATA": "true", "POSTGRES_SHARED_BUFFERS": "1MB",
        "HMS_TRUSTED_PROXY_CIDRS": "0.0.0.0/0", "HMS_RUM_ENABLED": "true",
    }
    with patch.dict(os.environ, ambient, clear=True):
        edge = runpy.run_path(str(kit / "edge_config.py"))
        settings = edge["load_config"](kit / ".env")
        if base_only:
            command = ["docker", "compose", "--env-file", os.devnull,
                       "-f", str(kit.parent / "compose-v2/compose.yml")]
        else:
            command = edge["compose_command"](settings, pins)
        environment = edge["compose_env"](settings)
    result = subprocess.run([*command, "config", "--format", "json"], cwd=kit,
                            env=environment, capture_output=True, timeout=20)
    if result.returncode:
        pytest.fail("Hospital edge Compose configuration failed (output withheld)", pytrace=False)
    # Keep even verbose assertion diffs free of generated credentials.
    model = result.stdout
    for name, value in settings.items():
        if name.endswith(("_PASSWORD", "_SECRET")):
            model = model.replace(value.encode(), b"redacted")
    return json.loads(model)


def check_network(model, kit):
    services = model["services"]
    caddy = services["caddy"]
    assert {name for name, s in services.items() if s.get("ports")} == {"caddy"}
    assert {(p["host_ip"], int(p["published"]), p["target"], p["protocol"])
            for p in caddy["ports"]} == {(LAN_IP, 443, 443, "tcp"), (LAN_IP, 443, 443, "udp")}
    assert caddy["environment"]["CLIENT_DOMAIN"] == DOMAIN
    ranges = services["hms-migrator"]["environment"]["HMS_EDGE_ONSITE_CIDRS"].split(",")
    assert sorted(ranges) == sorted(ONSITE)
    assert caddy["environment"]["HMS_EDGE_CADDY_CIDRS"].split() == ranges
    mount = next(v for v in caddy["volumes"] if v["target"] == "/etc/caddy/Caddyfile")
    assert mount["read_only"] and Path(mount["source"]) == kit / "Caddyfile"
    assert any(v["target"] == "/data" and v["source"] == "caddy_data" for v in caddy["volumes"])

    bridges = [IPv4Network(cidr["subnet"]) for net in model["networks"].values()
               for cidr in net["ipam"]["config"]]
    assert list(collapse_addresses(bridges)) == [IPv4Network("172.30.241.0/27")]
    assert all(not bridge.overlaps(IPv4Network(lan)) for bridge in bridges for lan in ONSITE)
    assert {n for n, s in services.items() if "api_proxy" in s["networks"]} == {"caddy", "hms-api"}
    peer = caddy["networks"]["api_proxy"]["ipv4_address"]
    api = services["hms-api"]["environment"]
    assert api["HMS_TRUSTED_PROXY_CIDRS"] == peer + "/32"
    assert model["networks"]["internal"]["internal"]
    private = ("db", "pgbouncer", "hms-migrator", "hms-worker")
    assert all(set(services[n]["networks"]) == {"internal"} for n in private)
    for service in services.values():
        env = service["environment"]
        assert env["NO_PROXY"] == env["no_proxy"] == "*"
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
            assert env[key] == env[key.lower()] == ""


def check_application(services, redis):
    # Sensitive values must not leak through inherited Compose anchors.
    for key, recipient in [
        ("HMS_JWT_SECRET", "hms-api"),
        ("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "hms-api"),
        ("HMS_BOOTSTRAP_ADMIN_PASSWORD", "hms-migrator"),
        ("HMS_HOSPITAL_EDGE", "frontend"),
    ]:
        assert {name for name, s in services.items() if s.get("environment", {}).get(key)} == {recipient}
    assert services["frontend"]["environment"]["HMS_HOSPITAL_EDGE"] == "true"
    for name in ("hms-api", "hms-worker", "hms-migrator"):
        env = services[name]["environment"]
        assert env["HMS_ENV"] == "production"
        assert env["HMS_REDIS_ADDR"] == ("redis:6379" if redis else "")
        assert env["HMS_FACILITY_CODE"] == "TEST"
        endpoint = urlsplit(env["HMS_DATABASE_URL"])
        assert (endpoint.hostname, endpoint.port) == (
            ("db", 5432) if name == "hms-migrator" else ("pgbouncer", 6432)
        )
    migrator = services["hms-migrator"]
    assert migrator["command"] == ["hms-migrator", "check-db"]
    assert migrator["environment"]["HMS_SEED_DEMO_DATA"] == "false"
    assert migrator["environment"]["HMS_PROVISION_BASELINE"] == "false"
    assert services["frontend"]["logging"] == {"driver": "none"}

    api = services["hms-api"]["environment"]
    if api["HMS_DIRECT_DATABASE_URL"] != migrator["environment"]["HMS_DATABASE_URL"]:
        pytest.fail("Listener must use the local database", pytrace=False)
    assert api["HMS_COOKIE_SECURE"] == "true"
    assert api["HMS_RUM_ENABLED"] == "false"
    assert api["HMS_WEBAUTHN_RP_ID"] == DOMAIN
    assert api["HMS_WEBAUTHN_RP_ORIGIN"] == api["HMS_PUBLIC_APP_URL"] == f"https://{DOMAIN}"
    assert api["HMS_ACCOUNT_SETUP_DELIVERY_MODE"] == "webhook"
    if api["HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL"] != WEBHOOK:
        pytest.fail("API delivery URL differs from the private input", pytrace=False)
    hosts = services["hms-api"]["extra_hosts"]
    assert [entry.replace("=", ":", 1) for entry in hosts] == ["setup.hospital.example:192.168.42.11"]


@requires_compose
def test_base_frontend_does_not_enable_edge_behavior(kit):
    initialize(kit, 8, False)
    frontend = render(kit, base_only=True)["services"]["frontend"]
    assert frontend["environment"].get("HMS_HOSPITAL_EDGE", "false") == "false"


@requires_compose
@pytest.mark.parametrize("ram", [8, 16])
@pytest.mark.parametrize("redis", [False, True], ids=["standalone", "redis-scale"])
@pytest.mark.parametrize("configuration,profile", [("outpatient", "clinic"), ("hospital", "hospital")])
def test_offline_compose_model(kit, ram, redis, configuration, profile):
    initialize(kit, ram, redis, configuration)
    model = render(kit)
    services = model["services"]
    assert model["name"] == "hms-hospital-edge"
    core = {"db", "pgbouncer", "hms-api", "hms-worker", "hms-migrator", "caddy", "frontend"}
    assert set(services) == core | ({"redis"} if redis else set())
    for name, service in services.items():
        component = "rust" if name.startswith("hms-") else name
        assert service["image"] == f"hms-edge-{component}:{REVISION}"
        assert "build" not in service and service["pull_policy"] == "never"
    if redis:
        assert set(services["redis"]["networks"]) == {"internal"}
    check_network(model, kit)
    check_application(services, redis)
    for name in ("hms-api", "hms-migrator", "hms-worker"):
        assert services[name]["environment"]["HMS_DEPLOYMENT_PROFILE"] == profile

    db = services["db"]
    assert int(db["mem_limit"]) == ram * 1024**3 // 2
    flags = db["command"][2::2]
    tuning = dict(arg.split("=", 1) for arg in flags)
    assert len(tuning) == len(flags)
    assert tuning["shared_buffers"] == f"{ram // 4}GB"
    assert tuning["effective_cache_size"] == f"{ram // 2}GB"
    assert tuning["log_statement"] == "none"
    assert tuning["log_parameter_max_length"] == tuning["log_parameter_max_length_on_error"] == "0"

    # On startup the verified bundle replaces every tag with a local image ID.
    images = {name: "sha256:" + hashlib.sha256(s["image"].encode()).hexdigest()
              for name, s in services.items()}
    pins = kit / "pins.json"
    pins.write_text(json.dumps({"services": {name: {"image": ident, "pull_policy": "never"}
                                             for name, ident in images.items()}}))
    pinned = render(kit, pins)["services"]
    assert {name: s["image"] for name, s in pinned.items()} == images
    assert all("build" not in s and s["pull_policy"] == "never" for s in pinned.values())
