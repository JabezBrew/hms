"""Real backup CLI, private storage and leases. All external clients are inert."""
from __future__ import annotations

import fcntl
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys

import pytest

from deployment_fixtures import copy_lease_helper

OPS = Path(__file__).resolve().parents[1]
CLOUD = ("RESTIC_REPOSITORY=s3:https://s3.amazonaws.com/fixture-bucket/archives\n"
         "RESTIC_PASSWORD=fixture-private\nAWS_ACCESS_KEY_ID=fixture-private\n"
         "AWS_SECRET_ACCESS_KEY=fixture-private\n")
CAPTURE = "AGE_RECIPIENT=age1" + "a" * 58 + "\nBACKUP_RESERVE_BYTES=1\n"
CLIENT = r'''
import hashlib, json, os, sys
from pathlib import Path
tool = Path(sys.argv[0]).name
base = Path(sys.argv[0]).parent
args = sys.argv[1:]
fail = (base / "fail").read_text()
print("fixture-private", file=sys.stderr)
assert not any("fixture-private" in arg for arg in args)
assert os.environ.get("DOCKER_HOST") == ("unix:///var/run/docker.sock" if tool == "docker" else None)
with (base / "calls").open("a") as log:
    print(tool, file=log)
data = b"PGDMPfixture-private" + bytes(range(256)) * 600
if tool == "docker":
    assert args[0] == "compose" and "hms-hospital-edge" in args
    if "psql" in args:
        query = sys.stdin.buffer.read()
        assert b"FROM facilities" in query and b"deployment_profile = :'profile'" in query
        assert "profile=" + os.environ["HMS_DEPLOYMENT_PROFILE"] in args
        secret = b"wrong" if fail == "wrong-db" else os.environ["DB_PASSWORD"].encode()
        print(hashlib.sha256(secret).hexdigest(), "-")
        print("f" if fail == "wrong-site" else "t")
        sys.exit()
    assert args[-6:-1] == ["exec", "-T", "db", "sh", "-c"]
    assert "pg_dump -Fc" in args[-1] and "AWS_ACCESS_KEY_ID" not in os.environ
    sys.stdout.buffer.write(b"bad" if fail == "header" else data)
    sys.exit(int(fail == "dump"))
if tool == "age":
    assert args == ["-r", "age1" + "a" * 58]
    assert "DB_PASSWORD" not in os.environ and "AWS_ACCESS_KEY_ID" not in os.environ
    assert sys.stdin.buffer.read() == data
    sys.stdout.buffer.write(b"age-encryption.org/v1\n-> fixture\n" + os.urandom(100))
    sys.exit(int(fail == "encrypt"))
assert tool == "restic" and "DB_PASSWORD" not in os.environ
assert os.environ["AWS_ACCESS_KEY_ID"] == "fixture-private"
assert args.pop(0) == "--no-cache"
remote = base / "remote"
metadata = base / "metadata"
if args == ["cat", "config", "--quiet"]:
    if fail == "offline": sys.exit(1)
    print(json.dumps({"version": 2, "id": "b" * 64}))
elif args[0] == "backup":
    archive = Path(args[-1])
    assert archive.name.endswith(".dump.age")
    assert archive.read_bytes().startswith(b"age-encryption.org/v1")
    remote.write_bytes(archive.read_bytes())
    tags = [args[i+1] for i, arg in enumerate(args) if arg == "--tag"]
    metadata.write_text(json.dumps([{"id": "a"*64, "tags": tags, "paths": [str(archive)]}]))
    print(json.dumps({"message_type": "summary", "snapshot_id": "a"*64}))
elif args[0] == "snapshots":
    print(metadata.read_text())
elif args[0] == "dump":
    sys.stdout.buffer.write(b"bad" if fail == "corrupt" else remote.read_bytes())
else:
    assert args == ["check"]
'''


def private(path, content):
    path.write_text(content)
    path.chmod(0o600)


@pytest.fixture
def jobs(tmp_path, request):
    root = tmp_path / "app"
    kit = root / "ops/hospital-edge"
    for source in ("backup_retention.py", "hospital-edge/backup.py", "hospital-edge/edge_config.py",
                   "hospital-edge/compose.yml", "compose-v2/compose.yml"):
        target = root / "ops" / source
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(OPS / source, target)
    copy_lease_helper(root, tmp_path / "leases/deploy.lock")
    state = tmp_path / "state"
    state.mkdir(mode=0o700)
    private(state / "capture.env", CAPTURE)
    for tool in ("docker", "age", "restic"):
        (tmp_path / tool).write_text(f"#!{sys.executable}\n" + CLIENT)
        (tmp_path / tool).chmod(0o700)
    environment = {"PATH": str(tmp_path) + os.pathsep + os.defpath, "HOME": str(tmp_path)}
    result = subprocess.run(
        [sys.executable, str(kit / "edge_config.py"), "init", "--build-sha", "a"*40,
         "--domain", "hms.hospital.local", "--lan-ip", "192.168.42.10", "--onsite-cidr",
         "192.168.42.0/24", "--facility-code", "TEST", "--facility-name", "Example Hospital",
         "--ram-gib", "8", "--webhook-ip", "192.168.42.11",
         "--configuration", getattr(request, "param", "hospital")],
        capture_output=True, env=environment, input=b"https://setup.hospital.example/hooks\n",
        timeout=10)
    assert result.returncode == 0

    def run(action, failure="", *, ok=True):
        (tmp_path / "fail").write_text(failure)
        result = subprocess.run(
            [sys.executable, str(kit / "backup.py"), action, str(state)],
            capture_output=True, timeout=10,
            env={**environment, "DOCKER_HOST": "ignored", "AWS_ACCESS_KEY_ID": "ignored",
                 "RESTIC_REPOSITORY": "ignored", "BACKUP_MAX_BYTES": "1"})
        if (result.returncode == 0) != ok or b"fixture-private" in (result.stdout + result.stderr):
            pytest.fail("Unexpected backup result or unsafe diagnostics", pytrace=False)

    return run, state, state / "spool"


@pytest.mark.parametrize("jobs", ["outpatient", "hospital"], indirect=True)
def test_capture_offline_queue_retries_verified_readback_and_skips_completed(jobs, tmp_path):
    run, state, spool = jobs
    run("capture")
    assert sorted((tmp_path / "calls").read_text().splitlines()) == ["age", "docker", "docker"]
    first, = spool.glob("*.dump.age")
    private(state / "sync.env", CLOUD.replace("s3.amazonaws.com", "b"*32 + ".r2.cloudflarestorage.com"))
    run("sync", "offline", ok=False)
    run("capture")
    for path in spool.iterdir():
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert b"fixture-private" not in path.read_bytes()
    assert len(list(spool.glob("*.dump.age"))) == 2
    run("sync", "corrupt", ok=False)
    assert not list(spool.glob("*.synced.json"))
    run("sync")
    assert len(list(spool.glob("*.synced.json"))) == 1
    assert (tmp_path / "remote").read_bytes() == first.read_bytes()
    run("sync")
    assert len(list(spool.glob("*.synced.json"))) == 2
    before = (tmp_path / "calls").read_bytes()
    run("sync")
    assert (tmp_path / "calls").read_bytes() == before
    assert len(list(spool.glob("*.dump.age"))) == 2


@pytest.mark.parametrize("failure", ["dump", "header", "encrypt", "budget", "wrong-db", "wrong-site"])
def test_interruptions_do_not_publish_or_remove_prior_capture(jobs, failure):
    run, state, spool = jobs
    run("capture")
    before = {path: path.read_bytes() for path in spool.iterdir()}
    if failure == "budget":
        private(state / "capture.env", CAPTURE + "BACKUP_MAX_BYTES=150\n")
    run("capture", failure, ok=False)
    assert before == {path: path.read_bytes() for path in spool.iterdir()}


@pytest.mark.parametrize("case", ["endpoint", "linked", "modified", "permissions", "owner", "recipient"])
def test_untrusted_uploads_refused_before_contact(jobs, tmp_path, case):
    run, state, spool = jobs
    run("capture")
    private(state / "sync.env", CLOUD)
    path, = spool.glob("*.dump.age")
    if case == "endpoint":
        private(state / "sync.env", CLOUD.replace("https://", "http://"))
    elif case == "linked":
        os.link(path, tmp_path / "other")
    elif case == "permissions":
        (state / "sync.env").chmod(0o644)
    elif case == "owner":
        (spool / ".hms-backup-owner.json").unlink()
        run("capture", ok=False)
    elif case == "recipient":
        private(state / "capture.env", CAPTURE.replace("a" * 58, "c" * 58))
    else:
        path.write_bytes(path.read_bytes()[:-1])
    run("sync", ok=False)
    assert "restic" not in (tmp_path / "calls").read_text()


def test_plugin_recipient_rejected_before_access_to_database(jobs, tmp_path):
    run, state, spool = jobs
    private(state / "capture.env", CAPTURE.replace("a" * 58, "plugin1" + "a" * 51))
    run("capture", ok=False)
    assert not spool.exists() and not (tmp_path / "calls").exists()


def test_sync_and_host_lease_are_independent(jobs, tmp_path):
    run, state, spool = jobs
    run("capture")
    private(state / "sync.env", CLOUD)
    lock = os.open(spool, os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run("sync", ok=False)
        run("capture")
    finally:
        os.close(lock)
    with (tmp_path / "leases/deploy.lock").open() as lease:
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        run("capture", ok=False)
        run("sync")
    assert len(list(spool.glob("*.dump.age"))) == 2
    assert len(list(spool.glob("*.synced.json"))) == 1
