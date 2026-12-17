"""Exercise the single-VM initializer on an isolated copy without deploying."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

import pytest


SOURCE = Path(__file__).resolve().parents[1] / "compose-v2"
SECRETS = {"HMS_JWT_SECRET": 128, "DB_PASSWORD": 64, "GRAFANA_ADMIN_PASSWORD": 48,
           "HMS_BOOTSTRAP_ADMIN_PASSWORD": 48}


@pytest.fixture
def kit(tmp_path):
    target = tmp_path / "ops/compose-v2"
    target.mkdir(parents=True)
    for name in ("init-facility.py", "env.example", "compose.yml"):
        shutil.copyfile(SOURCE / name, target / name)
    return target


def initialize(kit, mode="outpatient", *, name="Example St. Mary's", code="OFFICE_1",
               domain="clinic.example.test", accepted=True):
    result = subprocess.run(
        [sys.executable, str(kit / "init-facility.py"), mode, "--domain", domain,
         "--facility-name", name, "--facility-code", code],
        env={"PATH": os.defpath}, capture_output=True, text=True, timeout=10,
    )
    if (result.returncode == 0) != accepted or "Traceback" in result.stderr:
        pytest.fail("Unexpected initializer exit (private output withheld)", pytrace=False)
    if not accepted:
        return
    target = kit / ".env"
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    values = dict(line.split("=", 1) for line in target.read_text().splitlines()
                  if line and not line.startswith("#"))
    for key, length in SECRETS.items():
        value = values.pop(key)
        if not re.fullmatch(rf"[a-f0-9]{{{length}}}", value) or value in result.stdout + result.stderr:
            pytest.fail("Missing or disclosed generated secret", pytrace=False)
    return values


@pytest.mark.parametrize(("mode", "profile"), [("outpatient", "clinic"), ("hospital", "hospital")])
def test_first_install_only(kit, mode, profile):
    values = initialize(kit, mode)
    assert values["HMS_DEPLOYMENT_PROFILE"] == profile
    assert values["HMS_ENV"] == "production"
    assert values["HMS_SEED_DEMO_DATA"] == "false"
    assert "MULTI_FACILITY_MODE" not in values
    assert values["HMS_PROVISION_BASELINE"] == values["HMS_COOKIE_SECURE"] == "true"
    assert values["CLIENT_SLUG"] == "office--1"
    assert values["HMS_FACILITY_CODE"] == "OFFICE_1"
    assert values["RESTIC_REPOSITORY"].startswith("CHANGE_ME")
    assert not values["HMS_BOOTSTRAP_ADMIN_EMAIL"] and not values["ACME_EMAIL"]
    original = (kit / ".env").read_bytes()
    initialize(kit, "hospital", accepted=False)
    if (kit / ".env").read_bytes() != original:
        pytest.fail("Private settings were overwritten", pytrace=False)
    assert not list(kit.glob(".env.*"))


@pytest.mark.parametrize("options", [
    {"mode": "hospital_network"}, {"name": "Hospital\nHMS_ENV=staging"},
    {"name": "Clinic ${SHIFT}"}, {"domain": "clinic.example.test:8080"},
    {"domain": "clinic.localhost"}, {"code": "../TEST"}, {"code": "OFFICE-"},
    {"code": "OFFICE_"}, {"code": "OFFICE--1"},
])
def test_rejects_invalid_settings_before_writing(kit, options):
    initialize(kit, accepted=False, **options)
    assert not (kit / ".env").exists()


@pytest.mark.parametrize("other", ["hetzner-v2", "free-testing", "hospital-edge", "compose-v2"])
def test_never_shadows_an_existing_private_file_or_follows_a_link(kit, other):
    directory = kit.parent / other
    directory.mkdir(exist_ok=True)
    target = directory / ".env"
    target.symlink_to(kit / "not-created")
    initialize(kit, accepted=False)
    assert target.is_symlink() and not (kit / "not-created").exists()
    assert not (kit / ".env").exists()


@pytest.mark.skipif(shutil.which("docker") is None, reason="Compose requires Docker CLI")
@pytest.mark.parametrize(("mode", "profile"), [("outpatient", "clinic"), ("hospital", "hospital")])
def test_compose_uses_one_profile_and_only_api_receives_delivery(kit, mode, profile):
    initialize(kit, mode)
    target = kit / ".env"
    webhook = "https://delivery.example.test/setup"
    content = target.read_text().replace("ACME_EMAIL=\n", "ACME_EMAIL=ops@example.test\n")
    content = content.replace("HMS_BOOTSTRAP_ADMIN_EMAIL=\n", "HMS_BOOTSTRAP_ADMIN_EMAIL=admin@example.test\n")
    target.write_text(content.replace("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL=\n",
                                      f"HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL={webhook}\n"))
    result = subprocess.run(
        ["docker", "compose", "--env-file", str(target), "-f", str(kit / "compose.yml"),
         "config", "--format", "json"],
        cwd=kit, env={"PATH": os.environ["PATH"], "HOME": str(Path.home())},
        capture_output=True, timeout=15,
    )
    if result.returncode:
        pytest.fail("Compose rejected the synthetic installation (private output withheld)", pytrace=False)
    model = result.stdout
    for line in content.splitlines():
        key, _, value = line.partition("=")
        if key in SECRETS:
            model = model.replace(value.encode(), b"redacted")
    services = json.loads(model)["services"]
    for service in ("hms-api", "hms-worker", "hms-migrator"):
        env = services[service]["environment"]
        assert env["HMS_DEPLOYMENT_PROFILE"] == profile
        assert env["HMS_FACILITY_NAME"] == "Example St. Mary's"
        assert env["HMS_ENV"] == "production"
        assert env["HMS_PROVISION_BASELINE"] == ("true" if service == "hms-migrator" else "false")
    assert services["hms-migrator"]["environment"]["HMS_SEED_DEMO_DATA"] == "false"
    assert services["hms-api"]["environment"]["HMS_PUBLIC_APP_URL"] == "https://clinic.example.test"
    assert [key for key, service in services.items() if webhook in str(service)] == ["hms-api"]
