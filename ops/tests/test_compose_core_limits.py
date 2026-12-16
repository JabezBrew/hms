"""Verify the container policy without triggering a crash or inspecting a host."""
import os
from pathlib import Path
import shutil
import subprocess

import pytest
import yaml


KIT = Path(__file__).resolve().parents[1] / "compose-v2"
RUST_SERVICES = ("hms-api", "hms-worker", "hms-migrator")


def check_core_limits(model):
    for name in RUST_SERVICES:
        core = model["services"][name].get("ulimits", {}).get("core")
        assert core == {"soft": 0, "hard": 0}, name


def test_rust_service_core_limits_in_source():
    check_core_limits(yaml.safe_load((KIT / "compose.yml").read_text()))


@pytest.mark.skipif(shutil.which("docker") is None, reason="Docker Compose CLI unavailable")
@pytest.mark.parametrize("profile", ["direct", "free"])
def test_effective_rust_service_core_limits(profile):
    # Compose JSON can omit zero-valued fields. Its YAML renders both limits.
    command = ["docker", "compose", "--env-file", str(KIT / "env.example"),
               "-f", str(KIT / "compose.yml")]
    if profile == "free":
        command.extend(["-f", str(KIT.parent / "free-testing/compose.yml")])
    env = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"], "HMS_DEMO_SEED_PROFILE": "off"}
    result = subprocess.run([*command, "config"], env=env, capture_output=True, timeout=20)
    if result.returncode:
        pytest.fail("Synthetic Compose configuration failed (output withheld)", pytrace=False)
    check_core_limits(yaml.safe_load(result.stdout))
