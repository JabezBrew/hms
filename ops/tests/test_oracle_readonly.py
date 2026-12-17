"""Exercise the read-only Oracle controls with real local lease and ledger helpers."""
from pathlib import Path
import importlib.util
import os
import shutil
from types import SimpleNamespace

import pytest

OPS = Path(__file__).resolve().parents[1]


@pytest.fixture
def host(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("oracle_readonly", OPS / "oracle/remote.py")
    remote = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(remote)
    ops = tmp_path / "hms/ops"
    (ops / "free-testing").mkdir(parents=True)
    for file in ("prebuilt_release.py", "prebuilt_state.py", "prebuilt_retention.py",
                 "deploy-lease.py", "free-testing/stage-release.py"):
        shutil.copyfile(OPS / file, ops / file)
    lease = ops / "deploy-lease.py"
    state = tmp_path / ".hms-deploy-state"
    lock = state / "deploy.lock"
    # Every independent loader of the lease module must target the same isolated fixture.
    lease.write_text(lease.read_text() + f"\nLEASE_PATH = Path({str(lock)!r})\n"
                     f"LEGACY_LOCK_PATH = Path({str(tmp_path / 'absent')!r})\n")
    ledger = state / "prebuilt/hms-free-test/releases"
    for directory in (state, ledger.parent.parent, ledger.parent, ledger, ledger / "receipts", ledger / "events"):
        directory.mkdir(mode=0o700)
    lock.touch(mode=0o600)
    # A legacy fence would be imported if the writer initialization ran.
    (ops.parent / ".hms-schema-compatibility.local").write_text("202612170083")
    monkeypatch.setattr(remote, "trusted", lambda path: path)
    monkeypatch.setattr(remote.sys, "dont_write_bytecode", True)
    monkeypatch.setenv("HMS_DEPLOY_LEASE_FD", "")

    def docker(argv, **kwargs):
        assert argv == ["docker", "context", "inspect"]
        return SimpleNamespace(returncode=0, stdout=b'[{"Endpoints":{"docker":{"Host":"unix:///stub"}}}]')

    monkeypatch.setattr(remote.subprocess, "run", docker)
    stage = ops / "free-testing/stage-release.py"
    return SimpleNamespace(controls=lambda: remote.controls(stage, read_only=True),
                           state=state, lock=lock, ledger=ledger)


def test_status_uses_existing_kernel_lock_without_importing_fences(host):
    before = {path: path.stat().st_mtime_ns for path in host.state.rglob("*")}
    root, retention, state, fd = host.controls()
    try:
        assert state == host.ledger
        assert retention.state_helper.host_lease(root).inherited_fd() == fd
        with pytest.raises(BlockingIOError):
            host.controls()
    finally:
        os.close(fd)
    assert {path: path.stat().st_mtime_ns for path in host.state.rglob("*")} == before


@pytest.mark.parametrize("fault", ["missing_lock", "missing_events", "writable", "symlink"])
def test_status_refuses_unavailable_or_unsafe_state_without_repair(host, fault):
    events = host.ledger / "events"
    if fault == "missing_lock":
        host.lock.unlink()
    elif fault == "writable":
        events.chmod(0o770)
    else:
        events.rmdir()
        if fault == "symlink":
            events.symlink_to(host.ledger / "receipts")
    before = set(host.state.rglob("*"))
    with pytest.raises((RuntimeError, FileNotFoundError)):
        host.controls()
    assert set(host.state.rglob("*")) == before
