"""Synthetic Hospital Edge setup. Never consult a checkout's private settings."""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys

import pytest


KIT = Path(__file__).resolve().parents[1] / "hospital-edge"
SPEC = importlib.util.spec_from_file_location("edge_config", KIT / "edge_config.py")
edge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(edge)


def inputs():
    lines = (KIT / "env.example").read_text().splitlines()
    example = dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))
    settings = {k: example[k] for k in edge.INPUTS}
    settings["HMS_BUILD_SHA"] = "a1" * 20
    settings.update({key: secrets.token_hex(size) for key, size in edge.SECRET_BYTES.items()})
    assert set(edge.complete_config(settings)) == set(example)
    return settings


@pytest.mark.parametrize("key,invalid", [
    ("HMS_BUILD_SHA", "latest"),
    ("HMS_DEPLOYMENT_PROFILE", "hospital_network"),
    ("HMS_DEPLOYMENT_PROFILE", "outpatient"),
    ("HMS_DEPLOYMENT_PROFILE", "clinic "),
    ("HMS_DEPLOYMENT_PROFILE", ""),
    ("HMS_FACILITY_CODE", "MAIN\nCOMPOSE_PROFILES=redis-scale"),
    ("HMS_FACILITY_NAME", "Invalid $HOME"),
    ("CLIENT_DOMAIN", "hms.hospital.local:443"),
    ("CLIENT_DOMAIN", "*.hospital.local"),
    ("CLIENT_DOMAIN", "192.168.42.10"),
    ("CLIENT_DOMAIN", "x.localhost"),
    ("HMS_REDIS_ADDR", "external.test:6379"),
    ("HMS_EDGE_RAM_GIB", "7"),
    ("HMS_EDGE_RAM_GIB", "17"),
    ("HMS_JWT_SECRET", "0" * 128),
    ("DB_PASSWORD", "short"),
    ("HMS_BOOTSTRAP_ADMIN_PASSWORD", "CHANGE_ME"),
    ("HMS_EDGE_LAN_IP", "0.0.0.0"),
    ("HMS_EDGE_LAN_IP", "192.168.42.255"),
    ("HMS_EDGE_LAN_IP", "192.168.43.10"),
    ("HMS_EDGE_ONSITE_CIDRS", ""),
    ("HMS_EDGE_ONSITE_CIDRS", "192.168.42.10/24"),
    ("HMS_EDGE_ONSITE_CIDRS", "192.168.42.0/24,192.168.42.0/25"),
    ("HMS_EDGE_ONSITE_CIDRS", "10.0.0.0/8,192.168.42.0/24"),
    ("HMS_EDGE_ONSITE_CIDRS", "127.0.0.0/24,192.168.42.0/24"),
    ("HMS_EDGE_ONSITE_CIDRS", "192.168.42.0/24,203.0.113.0/24"),
    ("HMS_EDGE_ONSITE_CIDRS", "192.168.42.0/24,::/0"),
    ("HMS_EDGE_ONSITE_CIDRS", "172.30.241.8/29,192.168.42.0/24"),
    ("HMS_EDGE_WEBHOOK_IP", "172.30.241.21"),
    ("HMS_EDGE_WEBHOOK_IP", "192.168.42.10"),
    ("HMS_EDGE_WEBHOOK_IP", "203.0.113.5"),
    ("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "https://hms.hospital.local/setup"),
    ("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "https://user@setup.example.test/"),
    ("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "https://setup.example.test/hook?key=value"),
    ("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "https://setup.example.test:8080/hook"),
    ("HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "https://192.168.42.11/hook"),
])
def test_reject_unsafe_profile_inputs(key, invalid):
    valid = inputs()
    with pytest.raises(edge.ConfigError):
        edge.complete_config({**valid, key: invalid})


@pytest.mark.parametrize("ram,buffers,cache", [("9", "2304MB", "4608MB"), ("12", "3GB", "6GB")])
def test_intermediate_memory_sizes_and_separate_delivery_vlan(ram, buffers, cache):
    values = edge.complete_config(dict(inputs(), HMS_EDGE_RAM_GIB=ram, HMS_EDGE_WEBHOOK_IP="10.5.5.5"))
    assert values["POSTGRES_SHARED_BUFFERS"] == buffers
    assert values["POSTGRES_EFFECTIVE_CACHE_SIZE"] == cache
    assert values["POSTGRES_MEM_LIMIT"] == f"{int(ram) * 512}m"
    assert values["HMS_EDGE_CADDY_CIDRS"] == values["HMS_EDGE_ONSITE_CIDRS"] == "192.168.42.0/24"


@pytest.mark.parametrize("change", ["link", "symlink", "fifo", "owner", "mode", "length", "duplicate",
                                     "caddy", "webhook", "buffers", "encoding"])
def test_private_reader_refuses_unsafe_files_and_partial_edits(tmp_path, monkeypatch, change):
    private = tmp_path / ".env"
    values = edge.complete_config(inputs())
    values.update({"caddy": {"HMS_EDGE_CADDY_CIDRS": "0.0.0.0/0"},
                   "webhook": {"HMS_EDGE_WEBHOOK_HOST": "other.example.test"},
                   "buffers": {"POSTGRES_SHARED_BUFFERS": "8GB"}}.get(change, {}))
    private.touch(mode=0o600)
    private.write_text("".join(f"{k}={v}\n" for k, v in values.items()))
    if change == "link":
        os.link(private, tmp_path / "another")
    elif change == "symlink":
        private.symlink_to(private.rename(tmp_path / "original"))
    elif change == "fifo":
        private.unlink()
        os.mkfifo(private, 0o600)
    elif change == "owner":
        other = os.geteuid() + 1
        monkeypatch.setattr(os, "geteuid", lambda: other)
    elif change == "mode":
        private.chmod(0o640)
    elif change in ("length", "duplicate", "encoding"):
        with private.open("ab") as file:
            file.write({"length": b"#" * 8192, "duplicate": b"DB_PASSWORD=\n", "encoding": b"\xff"}[change])
    with pytest.raises(edge.ConfigError):
        edge.load_config(private)


def test_init_never_replaces_private_config_or_echoes_rejected_input(tmp_path):
    script = tmp_path / "edge_config.py"
    shutil.copyfile(KIT / "edge_config.py", script)
    command = [sys.executable, str(script), "init", "--build-sha", "a1" * 20, "--ram-gib", "8",
               "--domain", "hms.hospital.local", "--facility-code", "MAIN", "--facility-name", "Example",
               "--lan-ip", "192.168.42.10", "--webhook-ip", "192.168.42.11", "--onsite-cidr", "192.168.42.0/24"]
    private = tmp_path / ".env"
    rejected = subprocess.run([*command, "--configuration", "rejected"],
                              input="https://delivery.example.test/hook", text=True,
                              capture_output=True, timeout=10)
    assert rejected.returncode != 0 and not private.exists()
    if "rejected" in rejected.stderr or "Traceback" in rejected.stderr or rejected.stdout:
        pytest.fail("Unexpected configuration output withheld")
    private.write_text("preserve")
    for extra, url in [([], "https://delivery.example.test/hook"), ([], "http://rejected.example.test/"),
                       (["--configuration", "outpatient"], "https://delivery.example.test/hook"),
                       (["--unexpected", "rejected"], "")]:
        result = subprocess.run([*command, *extra], input=url, text=True, capture_output=True, timeout=10)
        assert result.returncode != 0
        if "rejected" in result.stderr or "Traceback" in result.stderr or result.stdout:
            pytest.fail("Unexpected configuration output withheld")
        if private.read_text() != "preserve":
            pytest.fail("Private configuration was replaced")
        assert not list(tmp_path.glob(".env.*"))
