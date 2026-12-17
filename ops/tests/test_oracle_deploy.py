"""Drive the real ./deploy launcher and CLI against a local synthetic release.

Only a temporary repository is touched. The producer, SSH and action modules
in that repository are stand-ins. No host, key, Docker engine or DB is used.
"""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[2]
FILES = {"manifest.json", "source.tar.gz", "images.tar.gz"}

RECORDER = """
from pathlib import Path
base = Path(__file__).resolve().parents[3]
mode = (base / "mode").read_text()
def record(event):
    with (base / "events").open("a") as stream:
        print(event, file=stream)
    if mode == "dirty-" + event:
        (base / "operator checkout" / "unexpected").touch()
    if mode == event:
        raise RuntimeError("blocked by synthetic gate")
"""

PRODUCER = RECORDER + """
import argparse, hashlib, json
parser = argparse.ArgumentParser()
parser.add_argument("--revision", required=True)
parser.add_argument("--output", required=True, type=Path)
parser.add_argument("--repository")
args = parser.parse_args()
assert args.revision == (base / "sha").read_text()
record("build")
args.output.mkdir(mode=0o700)
def archive(name):
    data = name.encode()
    (args.output / name).write_bytes(data)
    return dict(file=name, size=len(data), sha256=hashlib.sha256(data).hexdigest())
manifest = dict(format="hms-prebuilt-release-v1", platform="linux/arm64",
                revision=args.revision, source=archive("source.tar.gz"),
                images_archive=archive("images.tar.gz"))
if mode == "wrong-sha":
    manifest["revision"] = "0" * 40
if mode == "wrong-platform":
    manifest["platform"] = "linux/amd64"
if mode == "corrupt":
    (args.output / "images.tar.gz").write_bytes(b"bad upload")
if mode == "missing":
    (args.output / "source.tar.gz").unlink()
if mode != "incomplete":
    (args.output / "manifest.json").write_text(json.dumps(manifest))
"""

TRANSPORT = RECORDER + """
from types import SimpleNamespace
class TransportError(RuntimeError):
    pass
def load_config():
    record("config")
    return SimpleNamespace(public=False, env_file="/opt/hms-private/free-testing.env",
                           stage_tool="/opt/hms/ops/free-testing/stage-release.py",
                           domain="staging.example.invalid")

class Transport:
    def __init__(self, cfg):
        self.calls = iter(["preflight", "prepare", "stage", "apply"])
        self.sha = (base / "sha").read_text()
    def python(self, script, *args):
        step = next(self.calls)
        assert args[0] == self.sha
        compile(script, step, "exec")
        record(step)
        if step == "prepare":
            return {"reuse": "reuse", "unknown": "maybe"}.get(mode, "upload")
        if step == "stage":
            return "0" * 40 if mode == "wrong-stage" else self.sha
        return ""
    def upload(self, local, remote):
        assert Path(local).is_file() and Path(local).name == Path(remote).name
        assert str(remote).startswith("/opt/hms-bundles/")
        record("upload:" + Path(local).name)
"""

ACTIONS = RECORDER + """
def run(cfg, action, revision=None):
    if action == "verify" and mode != "standalone":
        assert revision == (base / "sha").read_text()
    if action == "cleanup" and mode == "digest":
        assert revision == "a" * 64
    elif action == "cleanup":
        assert revision is None
    if action == "rollback" and mode == "revision":
        assert revision == "b" * 40
    record(action)
"""


@pytest.fixture(scope="module")
def clean_checkout(tmp_path_factory):
    tmp_path = tmp_path_factory.mktemp("oracle-source")
    checkout = tmp_path / "operator checkout"
    oracle = checkout / "ops/oracle"
    oracle.mkdir(parents=True)
    producer = checkout / "ops/free-testing/build-release.py"
    producer.parent.mkdir()
    shutil.copy2(ROOT / "deploy", checkout / "deploy")
    shutil.copy2(ROOT / "ops/oracle/deploy.py", oracle / "deploy.py")
    producer.write_text(PRODUCER)
    (oracle / "transport.py").write_text(TRANSPORT)
    (oracle / "actions.py").write_text(ACTIONS)
    # Avoid operator-specific Git hooks, configuration and private deployment settings.
    env = dict(HOME=str(tmp_path), PATH=os.path.dirname(sys.executable) + os.pathsep + os.environ["PATH"],
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=checkout, env=env, text=True).strip()

    git("init", "-q")
    git("add", ".")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "commit", "-qm", "Synthetic release")
    sha = git("rev-parse", "HEAD")
    return checkout, env, sha


@pytest.fixture
def invoke(clean_checkout, tmp_path):
    source, env, sha = clean_checkout
    checkout = tmp_path / source.name
    shutil.copytree(source, checkout)
    env = dict(env, HOME=str(tmp_path))
    (tmp_path / "sha").write_text(sha)

    def run(*args, mode="", ok=True):
        (tmp_path / "mode").write_text(mode)
        events = tmp_path / "events"
        events.write_text("")
        result = subprocess.run([str(checkout / "deploy"), *args], cwd=tmp_path, env=env,
                                capture_output=True, text=True, timeout=15)
        output = result.stdout + result.stderr
        assert (result.returncode == 0) == ok, output
        assert "Traceback" not in output
        return events.read_text().splitlines(), output

    return run, checkout, sha


def test_deploy_checks_host_before_build_and_verifies_exact_release(invoke):
    run, _, _ = invoke
    events, _ = run()
    assert events[:4] == ["config", "preflight", "build", "prepare"]
    assert sorted(events[4:7]) == sorted("upload:" + name for name in FILES)
    assert events[7:] == ["stage", "apply", "verify", "cleanup"]


def test_reuse_never_overwrites_existing_bundle_or_skips_validation(invoke):
    run, _, _ = invoke
    events, _ = run(mode="reuse")
    assert events == ["config", "preflight", "build", "prepare", "stage", "apply", "verify", "cleanup"]


@pytest.mark.parametrize("mode,last", [
    ("config", "config"), ("preflight", "preflight"), ("build", "build"),
    ("dirty-build", "build"), ("dirty-stage", "stage"),
    ("wrong-sha", "build"), ("wrong-platform", "build"), ("corrupt", "build"),
    ("missing", "build"), ("incomplete", "build"), ("prepare", "prepare"),
    ("unknown", "prepare"), ("upload:images.tar.gz", "upload:images.tar.gz"),
    ("stage", "stage"), ("wrong-stage", "stage"), ("apply", "apply"),
    ("verify", "verify"),
])
def test_failure_stops_at_corresponding_gate(invoke, mode, last):
    run, _, _ = invoke
    events, _ = run(mode=mode, ok=False)
    assert events[-1] == last
    assert events.count(last) == 1
    if last not in ("apply", "verify"):
        assert "apply" not in events


@pytest.mark.parametrize("kind", ["tracked", "untracked"])
def test_dirty_checkout_refused_before_network_or_build(invoke, kind):
    run, checkout, _ = invoke
    target = checkout / ("deploy" if kind == "tracked" else "not-in-archive")
    with target.open("a") as stream:
        stream.write("\n# uncommitted change\n")
    events, _ = run(ok=False)
    assert not events
    events, output = run("--dry-run")
    assert not events
    assert "dirty" in output.lower() or "uncommitted" in output.lower()


def test_dry_run_is_local_without_config_and_previews_revision(invoke):
    run, _, sha = invoke
    events, output = run("--dry-run")
    assert not events
    assert sha in output


@pytest.mark.parametrize("args", [
    ("--",), ("not-a-command-123",), ("--apply", "a" * 64), ("cleanup", "a" * 64),
    ("--apply", "a" * 64, "cleanup"), ("cleanup", "--apply=" + "a" * 64),
    ("cleanup", "--apply"), ("cleanup", "--apply", "A" * 64),
    ("cleanup", "--apply", "a" * 63), ("cleanup", "--apply", "z" * 64),
    ("cleanup", "--apply", "a" * 64, "--apply", "a" * 64),
    ("cleanup", "--apply", "a" * 64, "b" * 40),
    ("verify", "a" * 40), ("rollback", "a" * 40, "b" * 40),
    ("staging",), ("compose", "--in-place"), ("--skip-migrations",),
    ("--skip-healthcheck",), ("--ignore-dirty",), ("--public",),
    ("--dry-run", "backup"), ("rollback", "HEAD"), ("rollback", "a" * 39),
])
def test_obsolete_unsafe_or_ambiguous_options_do_not_run(invoke, args):
    run, _, _ = invoke
    events, output = run(*args, ok=False)
    assert "not-a-command-123" not in output
    assert not events


@pytest.mark.parametrize("action", ["status", "verify", "logs", "backup", "rollback", "cleanup"])
def test_maintenance_actions_never_trigger_a_build(invoke, action):
    run, _, _ = invoke
    events, _ = run(action, mode="standalone")
    assert events == ["config", action]


def test_cleanup_failure_after_verified_release_does_not_retry_or_fail(invoke):
    run, _, _ = invoke
    events, output = run(mode="cleanup")
    assert events[-3:] == ["apply", "verify", "cleanup"]
    assert events.count("apply") == 1
    assert "cleanup" in output.lower()


def test_cleanup_apply_requires_explicit_digest_and_does_not_build(invoke):
    run, _, _ = invoke
    events, _ = run("cleanup", "--apply", "a" * 64, mode="digest")
    assert events == ["config", "cleanup"]


def test_rollback_accepts_exact_revision_without_build(invoke):
    run, _, _ = invoke
    events, _ = run("rollback", "b" * 40, mode="revision")
    assert events == ["config", "rollback"]


def test_dry_run_validates_existing_settings_locally(invoke):
    run, checkout, _ = invoke
    settings = checkout.parent / ".config/hms/oracle.json"
    settings.parent.mkdir(parents=True)
    settings.write_text("{}")
    events, _ = run("--dry-run")
    assert events == ["config"]
