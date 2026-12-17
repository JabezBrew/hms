"""Execute Oracle host scripts against synthetic archives without SSH or Docker."""
from __future__ import annotations

import hashlib
from pathlib import Path
import runpy
import shutil
import subprocess
import sys

import pytest

from test_prebuilt_release import Bundle, REVISION, archive

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def host(tmp_path, monkeypatch):
    """Run actual remote checks under a fake /opt. Never execute the deployment."""
    monkeypatch.syspath_prepend(str(ROOT / "ops/oracle"))
    scripts = runpy.run_path(str(ROOT / "ops/oracle/deploy.py"))
    opt = tmp_path.resolve() / "opt"
    opt.mkdir(mode=0o700)
    tool = opt / "installed/ops/free-testing/stage-release.py"
    tool.parent.mkdir(parents=True)
    shutil.copy2(ROOT / "ops/free-testing/stage-release.py", tool)
    for name in ("deploy-lease.py", "prebuilt_state.py", "prebuilt_release.py", "prebuilt_retention.py"):
        shutil.copy2(ROOT / "ops" / name, tool.parents[1] / name)
    bundle = Bundle(opt)
    # Git archives include explicit directory members as well as files.
    dirs = [(str(p.relative_to(bundle.root)), b"", "directory")
            for p in bundle.root.rglob("*") if p.is_dir()]
    archive(bundle.path / "source.tar.gz", dirs + bundle.members, REVISION)
    bundle.refresh()
    bundle.env.write_text("CLIENT_DOMAIN=staging.example.invalid\n" + bundle.env.read_text()
                          .replace("=true\nHMS_DEMO_SEED_PROFILE=smoke", "=false\nHMS_DEMO_SEED_PROFILE=off"))
    remote = opt / "hms-bundles" / REVISION
    release = opt / "hms-releases" / REVISION
    for parent in (remote.parent, release.parent):
        parent.mkdir(mode=0o700)
    digest = hashlib.sha256((bundle.path / "manifest.json").read_bytes()).hexdigest()

    def call(step, *args, ok=True, space=100, machine="aarch64"):
        # Isolate the process, emulate ARM64 and free disk, restrict staging
        # to the actual installed stage tool and intercept all service calls.
        guard = """
import platform, shutil, subprocess, sys
from types import SimpleNamespace
platform.system = lambda: 'Linux'
platform.machine = lambda: HOST_MACHINE
shutil.disk_usage = lambda _: SimpleNamespace(free=SPACE * 1024**3)
real_run = subprocess.run
def fake_run(command, **kw):
    if command[:4] == [sys.executable, '-I', '-B', sys.argv[2]]:
        return real_run(command, **kw)
    assert command[:3] == ['/bin/sh', 'ops/free-testing/deploy.sh', '--prebuilt-bundle']
    assert kw['env']['ENV_FILE'] == sys.argv[3]
    assert kw['env']['HMS_SEED_DEMO_DATA'] == 'false'
    assert kw['env']['HMS_DEMO_SEED_PROFILE'] == 'off'
    assert kw['check'] is True
    print(' '.join(command[3:]))
subprocess.run = fake_run
""".replace("SPACE", str(space)).replace("HOST_MACHINE", repr(machine))
        # The directory above fake /opt may have a shared temporary ancestor.
        script = scripts[step]
        for path in ("hms-releases", "hms-bundles"):
            placeholder = repr("/opt/" + path)
            assert script.count(placeholder) == 1
            script = script.replace(placeholder, repr(str(opt / path)))
        script = script.replace(
            "s = p.lstat()", f"if p == Path({str(opt.parent)!r}): break\n        s = p.lstat()")
        result = subprocess.run([sys.executable, "-I", "-B", "-", REVISION, str(tool),
                                 str(bundle.env), "staging.example.invalid", *args],
                                input=guard + script, capture_output=True, text=True, timeout=10)
        assert (result.returncode == 0) == ok, result.stderr
        if not ok:
            assert not result.stdout and "AssertionError" not in result.stderr
        return result.stdout.strip()

    return call, bundle, remote, release, digest


def test_installed_stage_verifier_and_resume_refuse_drift(host):
    call, bundle, remote, release, digest = host
    call("PREFLIGHT")
    call("PREPARE", digest, "100", space=1, ok=False)
    assert not remote.exists()
    assert call("PREPARE", digest, "100") == "upload"
    for file in bundle.path.iterdir():
        shutil.copy2(file, remote / file.name)
    assert call("PREPARE", digest, "100") == "reuse"
    call("PREPARE", "0" * 64, "100", ok=False)
    assert call("STAGE", digest) == REVISION
    assert call("APPLY", digest, "access") == str(remote)
    assert call("APPLY", digest, "public") == str(remote) + " --public"
    call("APPLY", digest, "invalid", ok=False)
    extra = release / ".env"
    extra.touch()
    call("APPLY", digest, "access", ok=False)
    extra.unlink()
    (release / "ops/free-testing/deploy.sh").write_text("modified")
    call("APPLY", digest, "access", ok=False)


def test_remote_rejects_reseeding_domain_drift_and_unsafe_storage(host):
    call, bundle, remote, _, _ = host
    original = bundle.env.read_text()
    for unsafe in (original.replace("=false", "=true").replace("=off", "=smoke"),
                   original.replace("staging.example.invalid", "other.example.invalid")):
        bundle.env.write_text(unsafe)
        call("PREFLIGHT", ok=False)
    bundle.env.write_text(original)
    remote.parent.chmod(0o755)
    call("PREFLIGHT", ok=False)


def test_preflight_requires_arm64_and_trusted_control_tree(host):
    call, bundle, remote, release, _ = host
    call("PREFLIGHT", machine="x86_64", ok=False)
    controls = bundle.env.parent / "installed/ops"
    controls.chmod(0o777)
    call("PREFLIGHT", ok=False)
    controls.chmod(0o700)
    (controls / "prebuilt_retention.py").unlink()
    call("PREFLIGHT", ok=False)
    assert not remote.exists() and not release.exists()


@pytest.mark.parametrize("archive_name", ["source.tar.gz", "images.tar.gz"])
def test_staging_and_activation_reject_corrupt_archives(host, archive_name):
    call, bundle, remote, release, digest = host
    assert call("PREPARE", digest, "100") == "upload"
    for file in bundle.path.iterdir():
        shutil.copy2(file, remote / file.name)
    target = remote / archive_name
    target.write_bytes(b"truncated")
    call("STAGE", digest, ok=False)
    assert not release.exists()
    shutil.copy2(bundle.path / archive_name, target)
    assert call("STAGE", digest) == REVISION
    assert call("STAGE", digest) == REVISION
    target.write_bytes(b"changed after staging")
    call("APPLY", digest, "access", ok=False)
    assert release.exists()


def test_partial_directory_and_symlink_cannot_become_reusable_releases(host):
    call, bundle, remote, release, digest = host
    assert call("PREPARE", digest, "100") == "upload"
    call("PREPARE", digest, "100", ok=False)
    for file in bundle.path.iterdir():
        shutil.copy2(file, remote / file.name)
    release.symlink_to(bundle.root, target_is_directory=True)
    call("STAGE", digest, ok=False)
    call("APPLY", digest, "access", ok=False)
    assert release.is_symlink()
