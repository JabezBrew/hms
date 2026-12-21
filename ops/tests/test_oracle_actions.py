"""Offline tests for the operator command and its remote checks."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, mock_open

import pytest


ORACLE = Path(__file__).resolve().parents[1] / "oracle"
CURRENT = "a" * 40
PREVIOUS = "b" * 40
EPOCH = "202612210084"
BASE = "https://example.invalid"
ACCESS = "test.cloudflareaccess.com"
CANARY = "private-output-must-not-escape"


def load(name):
    spec = importlib.util.spec_from_file_location(f"oracle_test_{name}", ORACLE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def operator(monkeypatch):
    monkeypatch.syspath_prepend(str(ORACLE))
    actions = load("actions")
    transport = Mock()
    monkeypatch.setattr(actions, "Transport", lambda config: transport)
    cfg = SimpleNamespace(stage_tool=Path("/opt/hms/ops/free-testing/stage-release.py"),
                          env_file=Path("/opt/hms-private/free-testing.env"),
                          domain="example.invalid", public=False)
    return actions, transport, cfg


@pytest.fixture
def remote(monkeypatch):
    monkeypatch.syspath_prepend(str(ORACLE))
    return load("remote")


@pytest.mark.parametrize("action", ["status", "verify", "backup", "logs", "rollback"])
@pytest.mark.parametrize("public", [True, False])
def test_operator_dispatches_only_requested_action(operator, capsys, action, public):
    actions, transport, cfg = operator
    cfg.public = public
    reply = {"revision": CURRENT, "schema_epoch": EPOCH}
    if action == "logs":
        reply["counts"] = {"error": 1, "warning": 2, "other": 3}
    transport.python.return_value = json.dumps(reply)
    actions.run(cfg, action)
    transport.python.assert_called_once()
    script, *args = transport.python.call_args.args
    assert script and args == [action, "auto", str(cfg.stage_tool), str(cfg.env_file),
                               cfg.domain, "public" if public else "access"]
    output = capsys.readouterr()
    assert str(cfg.env_file) not in output.out + output.err


@pytest.mark.parametrize("reply", [
    "broken response", "[]", "null",
    json.dumps({"revision": CURRENT, "schema_epoch": EPOCH, "extra": CANARY}),
    json.dumps({"revision": CURRENT[:12], "schema_epoch": EPOCH}),
    json.dumps({"revision": CURRENT, "schema_epoch": True}),
    json.dumps({"revision": CURRENT, "schema_epoch": CANARY}),
])
def test_untrusted_remote_output_is_rejected_without_echo(operator, capsys, reply):
    actions, transport, cfg = operator
    transport.python.return_value = reply
    with pytest.raises(RuntimeError) as failure:
        actions.run(cfg, "status")
    output = capsys.readouterr()
    assert CANARY not in str(failure.value) + output.out + output.err


@pytest.mark.parametrize("action", ["verify", "rollback"])
def test_requested_revision_must_match_response(operator, action):
    actions, transport, cfg = operator
    transport.python.return_value = json.dumps({"revision": CURRENT, "schema_epoch": EPOCH})
    with pytest.raises(RuntimeError):
        actions.run(cfg, action, PREVIOUS)
    assert transport.python.call_args.args[2] == PREVIOUS


@pytest.mark.parametrize("action,revision", [
    ("status", CURRENT), ("backup", CURRENT), ("logs", CURRENT), ("unknown", None),
    ("rollback", "HEAD"), ("rollback", "a" * 39), ("verify", CURRENT + "\n"),
])
def test_invalid_request_never_reaches_the_host(operator, action, revision):
    actions, transport, cfg = operator
    with pytest.raises(RuntimeError):
        actions.run(cfg, action, revision)
    transport.python.assert_not_called()


@pytest.mark.parametrize("counts", [
    {"error": 1, "warning": 0}, {"error": 1, "warning": 0, "other": -1},
    {"error": True, "warning": 0, "other": 1},
    {"error": 1, "warning": 0, "other": 1, "raw": CANARY},
])
def test_logs_accept_only_aggregate_counters(operator, counts, capsys):
    actions, transport, cfg = operator
    transport.python.return_value = json.dumps(
        {"revision": CURRENT, "schema_epoch": EPOCH, "counts": counts})
    with pytest.raises(RuntimeError) as failure:
        actions.run(cfg, "logs")
    output = capsys.readouterr()
    assert CANARY not in output.out + output.err + str(failure.value)


def test_rollback_uses_only_a_verified_same_epoch_anchor(remote):
    current, previous = "c" * 64, "d" * 64
    plan = {"current": current, "rollback": previous, "blocked": []}
    receipts = {
        current: {"manifest": {"schema_epoch": EPOCH, "revision": CURRENT}},
        previous: {"manifest": {"schema_epoch": EPOCH, "revision": PREVIOUS}},
    }
    events = {key: {"exposure": "public", "tunnel": True} for key in receipts}

    def select(revision="auto"):
        return remote.rollback_target(plan, receipts, events, revision, "public")

    assert select() == previous
    assert select(PREVIOUS) == previous
    with pytest.raises(RuntimeError):
        select(CURRENT)
    with pytest.raises(RuntimeError):
        select("1" * 40)
    for data, field, bad in (
        (plan, "rollback", None), (plan, "blocked", ["incomplete receipt"]),
        (receipts[previous]["manifest"], "schema_epoch", "202612170081"),
        (receipts[previous]["manifest"], "revision", CURRENT),
        (events[previous], "tunnel", False), (events[previous], "exposure", "access"),
    ):
        saved = data[field]
        data[field] = bad
        with pytest.raises(RuntimeError):
            select()
        data[field] = saved


def test_public_probe_requires_both_anonymous_denials_and_release_identity(remote, monkeypatch):
    build = {"commit": CURRENT, "mode": "production"}
    replies = {
        "/api/v2/health/ready": (200, "", b"{}"),
        "/build-info.json": (200, "", json.dumps(build).encode()),
        "/api/v2/auth/me": (401, "", b""),
        "/api/v2/patients": (401, "", b""),
    }
    fetch = Mock(side_effect=lambda url: replies[url.removeprefix(BASE)])
    monkeypatch.setattr(remote, "fetch", fetch)
    remote.probe(BASE, None, CURRENT)
    assert {c.args[0] for c in fetch.call_args_list} == {BASE + path for path in replies}
    for path, status, payload in (
        ("/api/v2/health/ready", 503, b""), ("/api/v2/auth/me", 200, b""),
        ("/api/v2/patients", 302, b""), ("/build-info.json", 404, b""),
        ("/build-info.json", 200, json.dumps(dict(build, commit=PREVIOUS)).encode()),
        ("/build-info.json", 200, json.dumps(dict(build, mode="development")).encode()),
    ):
        saved = replies[path]
        replies[path] = status, "", payload
        with pytest.raises(RuntimeError):
            remote.probe(BASE, None, CURRENT)
        replies[path] = saved


def test_access_probe_requires_exact_https_challenge_host(remote, monkeypatch):
    fetch = Mock(return_value=(302, f"https://{ACCESS}/cdn-cgi/access/login", b""))
    monkeypatch.setattr(remote, "fetch", fetch)
    remote.probe(BASE, ACCESS, CURRENT)
    assert {BASE + "/", BASE + "/api/v2/health/ready"} <= {c.args[0] for c in fetch.call_args_list}
    for status, location in (
        (200, ""), (302, f"http://{ACCESS}/login"), (302, f"https://{ACCESS}.invalid/login"),
        (302, f"https://{ACCESS}@example.invalid/login"),
    ):
        fetch.return_value = status, location, b""
        with pytest.raises(RuntimeError):
            remote.probe(BASE, ACCESS, CURRENT)


def test_logs_limit_reads_and_return_only_severity_counts(remote, monkeypatch):
    raw = f'{{"level":"ERROR","message":"{CANARY}"}}\nWARN {CANARY}\nINFO {CANARY}\n'.encode()
    run = Mock(return_value=SimpleNamespace(returncode=0, stdout=raw))
    monkeypatch.setattr(remote.subprocess, "run", run)
    cid = "a" * 64
    assert remote.log_counts([cid]) == {"error": 1, "warning": 1, "other": 1}
    assert run.call_args.args[0] == ["docker", "logs", "--tail", "200", cid]
    run.reset_mock()
    with pytest.raises(RuntimeError):
        remote.log_counts(["--follow"])
    run.assert_not_called()


@pytest.fixture
def host(remote, monkeypatch):
    """Exercise remote.execute with an in-memory ledger and no host effects."""
    class ReleasePath(type(Path())):
        legacy = False
        extras = ()

        def is_file(self):
            return not self.legacy

        def rglob(self, pattern):
            return (self / name for name in self.extras)

        def is_symlink(self):
            return False

    monkeypatch.setattr(remote, "Path", ReleasePath)
    monkeypatch.setattr(remote, "os", SimpleNamespace(environ={"UNRELATED": CANARY}, umask=Mock(),
                                                     path=SimpleNamespace(lexists=lambda path: False)))
    monkeypatch.setattr(remote, "tarfile", SimpleNamespace(open=mock_open()))
    monkeypatch.setattr(remote, "sys", SimpleNamespace(dont_write_bytecode=False))
    shell = Mock()
    monkeypatch.setattr(remote.subprocess, "run", shell)
    monkeypatch.setattr(remote, "probe", Mock())
    monkeypatch.setattr(remote, "trusted", lambda path: path)
    current, previous = "c" * 64, "d" * 64
    releases, events = {}, {}
    for key, sha in [(current, CURRENT), (previous, PREVIOUS)]:
        releases[key] = {"manifest": {"schema_epoch": EPOCH, "revision": sha}}
        events[key] = {"verified_root": f"/opt/hms-releases/{sha}", "bundle": f"/opt/hms-bundles/{sha}",
                       "exposure": "access", "tunnel": True}
    ledger = Mock()
    ledger.prebuilt.PROJECT = "hms-free-test"
    ledger.all_containers.return_value = []
    env = {"CLIENT_DOMAIN": "example.invalid", "HMS_TEST_HTTP_PORT": "8080",
           "HMS_TEST_ACCESS_TEAM_DOMAIN": ACCESS}
    ledger.prebuilt.read_env.return_value = env
    ledger.prebuilt.seed_settings.return_value = ("false", "off")
    ledger.verify_anchor.side_effect = lambda receipt, event, **kw: receipt["manifest"]
    ledger.event_name.return_value = "verified"
    ledger.plan.return_value = {"current": current, "rollback": previous, "blocked": []}

    def pointer(key):
        return {"receipt": key, "event": "verified"}, releases, events, "digest"

    ledger.read_ledger.side_effect = [pointer(current), pointer(previous)]
    controls = Mock(return_value=(Path("/opt/hms"), ledger, Path("/state/releases"), 14))
    monkeypatch.setattr(remote, "controls", controls)
    private = "/opt/hms-private/free-testing.env"

    def execute(action):
        return remote.execute(action, "auto", "/opt/hms/ops/free-testing/stage-release.py",
                              private, "example.invalid", "access")

    return SimpleNamespace(run=execute, shell=shell, ledger=ledger, events=events, private=private,
                           previous=previous, current=current, pointer=pointer, remote=remote)


@pytest.mark.parametrize("action", ["backup", "rollback"])
def test_mutation_preserves_host_lease_and_trusted_environment(host, action):
    result = host.run(action)
    assert not host.remote.controls.call_args.kwargs.get("read_only")
    host.ledger.prebuilt.verify_source.assert_called()
    sha = PREVIOUS if action == "rollback" else CURRENT
    assert result == {"revision": sha, "schema_epoch": EPOCH}
    host.shell.assert_called_once()
    call = host.shell.call_args
    options = call.kwargs
    assert options["check"] is True and options["pass_fds"] == (14,)
    assert options["cwd"] == Path("/opt/hms-releases") / sha
    assert options["stdout"] == options["stderr"] == host.remote.subprocess.DEVNULL
    assert options["env"]["ENV_FILE"] == host.private
    assert options["env"]["BACKUP_DIR"] == "/state/backups"
    assert options["env"]["HMS_SEED_DEMO_DATA"] == "false"
    assert options["env"]["HMS_DEMO_SEED_PROFILE"] == "off"
    assert "UNRELATED" not in options["env"]
    host.ledger.prebuilt.verify_environment.assert_called_once()
    if action == "backup":
        assert call.args[0] == ["/bin/sh", "ops/compose-v2/backup-postgres.sh"]
        assert options["env"]["BACKUP_PIN"] == "true"
        assert options["env"]["HMS_BUILD_SHA"] == CURRENT
        host.remote.probe.assert_not_called()
    else:
        assert call.args[0] == ["/bin/sh", "ops/free-testing/deploy.sh", "--prebuilt-bundle",
                                f"/opt/hms-bundles/{PREVIOUS}"]
        assert host.ledger.require_running_current.call_count == 2
        assert [c.args for c in host.remote.probe.call_args_list] == [
            ("http://127.0.0.1:8080", None, PREVIOUS), (BASE, ACCESS, PREVIOUS)]


@pytest.mark.parametrize("action", ["backup", "rollback"])
@pytest.mark.parametrize("fault", ["demo_seed", "wrong_domain", "source", "ledger", "stale_container", "env"])
def test_unsafe_mutation_stops_before_shell(host, action, fault):
    ledger = host.ledger
    if fault == "demo_seed":
        ledger.prebuilt.seed_settings.return_value = ("true", "smoke")
    elif fault == "wrong_domain":
        ledger.prebuilt.read_env.return_value["CLIENT_DOMAIN"] = "other.invalid"
    elif fault == "source":
        ledger.prebuilt.verify_source.side_effect = RuntimeError
    elif fault == "ledger":
        ledger.event_name.return_value = "stale"
    elif fault == "stale_container":
        ledger.require_running_current.side_effect = RuntimeError
    elif fault == "env":
        ledger.prebuilt.verify_environment.side_effect = RuntimeError
    with pytest.raises(RuntimeError):
        host.run(action)
    host.shell.assert_not_called()


def test_stale_post_rollback_receipt_does_not_pass(host):
    host.ledger.read_ledger.side_effect = [host.pointer(host.current), host.pointer(host.current)]
    with pytest.raises(RuntimeError):
        host.run("rollback")
    host.shell.assert_called_once()
    host.remote.probe.assert_not_called()


def test_untracked_override_blocks_operator_commands(host):
    host.remote.Path.extras = ("compose.override.yml",)
    with pytest.raises(RuntimeError):
        host.run("backup")
    host.shell.assert_not_called()


def test_verify_probes_both_origin_and_access_edge_without_mutations(host):
    assert host.run("verify")["revision"] == CURRENT
    host.ledger.prebuilt.verify_source.assert_called_once()
    host.shell.assert_not_called()
    assert [c.args for c in host.remote.probe.call_args_list] == [
        ("http://127.0.0.1:8080", None, CURRENT), (BASE, ACCESS, CURRENT)]


def test_legacy_rollback_pins_active_backup_before_switching(host):
    host.remote.Path.legacy = True
    assert host.run("rollback")["revision"] == PREVIOUS
    backup, deploy = host.shell.call_args_list
    assert backup.args[0] == ["/bin/sh", "ops/compose-v2/backup-postgres.sh"]
    assert backup.kwargs["cwd"] == Path("/opt/hms-releases") / CURRENT
    assert backup.kwargs["env"]["HMS_BUILD_SHA"] == CURRENT
    assert backup.kwargs["env"]["BACKUP_PIN"] == "true"
    assert backup.kwargs["pass_fds"] == deploy.kwargs["pass_fds"] == (14,)
    assert deploy.kwargs["cwd"] == Path("/opt/hms-releases") / PREVIOUS


def test_legacy_rollback_stops_on_backup_failure(host):
    host.remote.Path.legacy = True
    host.shell.side_effect = host.remote.subprocess.CalledProcessError(1, "backup")
    with pytest.raises(host.remote.subprocess.CalledProcessError):
        host.run("rollback")
    host.shell.assert_called_once()
    assert host.shell.call_args.args[0][-1] == "ops/compose-v2/backup-postgres.sh"
    host.remote.probe.assert_not_called()


def migrator(project, running, oneoff):
    labels = {"com.docker.compose.project": project, "com.docker.compose.service": "hms-migrator",
              "com.docker.compose.oneoff": oneoff}
    return {"Config": {"Labels": labels}, "State": {"Running": running}}


@pytest.mark.parametrize("action", ["backup", "rollback"])
@pytest.mark.parametrize("oneoff", ["True", "False"])
def test_running_project_migration_blocks_mutation_even_under_lease(host, action, oneoff):
    host.ledger.all_containers.return_value = [
        migrator("unrelated", True, "False"),
        migrator(host.ledger.prebuilt.PROJECT, True, oneoff),
    ]
    with pytest.raises(RuntimeError):
        host.run(action)
    host.shell.assert_not_called()


def test_completed_and_other_project_migrations_do_not_block_backup(host):
    host.ledger.all_containers.return_value = [
        migrator("unrelated", True, "True"),
        migrator(host.ledger.prebuilt.PROJECT, False, "True"),
    ]
    assert host.run("backup")["revision"] == CURRENT
    host.shell.assert_called_once()


@pytest.mark.parametrize("action", ["status", "logs"])
def test_diagnostics_use_read_only_controls_and_avoid_source_walks(host, action, monkeypatch):
    counts = Mock(return_value={"error": 0, "warning": 0, "other": 2})
    monkeypatch.setattr(host.remote, "log_counts", counts)
    host.ledger.all_containers.return_value = [
        {"Id": str(i) * 64, "State": {"Running": True}, "Config": {"Labels": {
            "com.docker.compose.project": host.ledger.prebuilt.PROJECT,
            "com.docker.compose.oneoff": "False",
            "com.docker.compose.service": service,
        }}}
        for i, service in enumerate(("hms-api", "hms-worker", "frontend"))
    ]
    assert host.run(action)["revision"] == CURRENT
    assert host.remote.controls.call_args.kwargs["read_only"] is True
    assert host.ledger.verify_anchor.call_args.kwargs["verify_source"] is False
    host.ledger.require_running_current.assert_called_once()
    host.ledger.prebuilt.verify_source.assert_not_called()
    host.remote.tarfile.open.assert_not_called()
    host.shell.assert_not_called()
    if action == "logs":
        counts.assert_called_once_with(["0" * 64, "1" * 64])
    else:
        counts.assert_not_called()


DIGEST = "a" * 64
OBSOLETE = "hms-prebuilt-rust:" + "c" * 40


@pytest.mark.parametrize("apply", [True, False])
def test_cleanup_requires_review_and_a_real_rollback_tree(host, apply):
    plan = host.ledger.plan.return_value
    plan.update(digest=DIGEST, proposals=[{"ref": OBSOLETE}])
    result = host.remote.execute("cleanup", DIGEST if apply else "auto", "/opt/hms/ops/free-testing/stage-release.py",
                                 host.private, "example.invalid", "access")
    assert result == {"tags": [OBSOLETE], "blocked": False, "digest": DIGEST}
    assert host.ledger.prebuilt.verify_source.call_count == 2
    if apply:
        host.ledger.apply.assert_called_once_with(Path("/opt/hms"), Path("/state/releases"), DIGEST)
    else:
        host.ledger.apply.assert_not_called()
    host.shell.assert_not_called()


@pytest.mark.parametrize("fault", ["digest", "empty", "blocked", "exposure", "schema", "current"])
def test_cleanup_refuses_changed_plan_or_unsafe_anchor(host, fault):
    plan = host.ledger.plan.return_value
    plan.update(digest=DIGEST, proposals=[{"ref": OBSOLETE}])
    if fault == "digest":
        plan["digest"] = "b" * 64
    elif fault == "empty":
        plan["proposals"] = []
    elif fault == "blocked":
        plan["blocked"] = ["missing rollback"]
    elif fault == "exposure":
        host.events[host.previous]["exposure"] = "public"
    elif fault == "schema":
        host.pointer(host.previous)[1][host.previous]["manifest"]["schema_epoch"] = "202612170081"
    elif fault == "current":
        plan["current"] = host.previous
    with pytest.raises(RuntimeError):
        host.remote.execute("cleanup", DIGEST, "/opt/hms/ops/free-testing/stage-release.py",
                            host.private, "example.invalid", "access")
    host.ledger.apply.assert_not_called()


def test_cleanup_never_echoes_arbitrary_remote_tags(operator, capsys):
    actions, transport, cfg = operator
    response = dict(blocked=False, digest=DIGEST, tags=[OBSOLETE])
    transport.python.return_value = json.dumps(response)
    actions.run(cfg, "cleanup")
    output = capsys.readouterr().out
    assert OBSOLETE in output and "./deploy cleanup --apply " + DIGEST in output
    response["tags"].append(CANARY)
    transport.python.return_value = json.dumps(response)
    with pytest.raises(RuntimeError):
        actions.run(cfg, "cleanup")
    assert CANARY not in capsys.readouterr().out
