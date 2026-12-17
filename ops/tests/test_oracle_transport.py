"""Oracle transport contracts using only temporary fixtures and a recording SSH substitute."""
from __future__ import annotations

import base64
import importlib.util
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
from unittest.mock import Mock
from subprocess import run as run_local_python

import pytest

MODULE = Path(__file__).resolve().parents[1] / "oracle" / "transport.py"
ALIAS = "synthetic-oracle"
PIN = base64.b64encode(b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20" + bytes(range(32))).decode()
BUNDLE = "/opt/hms-bundles/" + "a" * 40
HOST = "100.64." + "0.1"  # synthetic address, never contacted


@pytest.fixture
def ssh(monkeypatch):
    # Prevent live transport even if the test accidentally invokes a different subprocess API.
    real_popen = subprocess.Popen

    def only_local_python(command, **options):
        if command[:3] != [sys.executable, "-I", "-c"] or options.get("shell"):
            raise AssertionError("unexpected process")
        return real_popen(command, **options)

    monkeypatch.setattr(subprocess, "Popen", only_local_python)
    recording = Mock(return_value=subprocess.CompletedProcess([], 0, b"ok\n", None))
    monkeypatch.setattr(subprocess, "run", recording)
    return recording


@pytest.fixture
def transport(monkeypatch, ssh):
    spec = importlib.util.spec_from_file_location("oracle_transport_tests", MODULE)
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def config(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    path = tmp_path / ".config/hms/oracle.json"
    path.parent.mkdir(parents=True, mode=0o700)
    identity = tmp_path / "identity"
    identity.write_text("synthetic placeholder")
    identity.chmod(0o600)
    hosts = tmp_path / "pinned_hosts"
    hosts.write_text(f"{ALIAS} ssh-ed25519 {PIN}\n")
    hosts.chmod(0o600)
    values = dict(host=HOST, host_key_alias=ALIAS, identity_file=str(identity), known_hosts_file=str(hosts))
    path.write_text(json.dumps(values))
    path.chmod(0o600)
    return path


def test_private_config_defaults_to_access(config, transport, ssh):
    cfg = transport.load_config()
    assert cfg.public is False
    assert cfg.user == "ubuntu"
    assert cfg.domain == "staging.thehms.systems"
    assert str(cfg.env_file) == "/opt/hms-private/free-testing.env"
    ssh.assert_not_called()


@pytest.mark.parametrize("field,value", [
    ("host", "192.0.2.1"), ("host", "127.0.0.1"), ("host", "100.128.0.1"),
    ("host", HOST + " -oProxyCommand=invalid"), ("host", "hms-staging"),
    ("user", "root"), ("user", "-v"), ("user", "a@b"),
    ("domain", "example.test/path"), ("domain", "https://example.test"),
    ("public", "false"), ("public", 1), ("unknown", True),
    ("host_key_alias", "*"), ("host_key_alias", "host,other"),
    ("env_file", "/opt/../tmp/unsafe.env"), ("stage_tool", "/tmp/stage-release.py"),
    ("identity_file", "relative"), ("known_hosts_file", "/dev/null"),
])
def test_reject_untrusted_configuration(config, transport, ssh, field, value):
    cfg = json.loads(config.read_text())
    cfg[field] = value
    config.write_text(json.dumps(cfg))
    with pytest.raises(transport.TransportError):
        transport.load_config(config)
    ssh.assert_not_called()


def test_reject_duplicate_fields(config, transport):
    config.write_text(config.read_text()[:-1] + ', "public": true, "public": false}')
    with pytest.raises(transport.TransportError):
        transport.load_config(config)


@pytest.mark.parametrize("field", [None, "identity_file", "known_hosts_file"])
@pytest.mark.parametrize("defect", ["missing", "symlink", "unsafe_mode"])
def test_require_safe_local_files(config, transport, field, defect):
    path = config if field is None else Path(json.loads(config.read_text())[field])
    if defect == "unsafe_mode":
        path.chmod(0o666 if field == "known_hosts_file" else 0o644)
    else:
        peer = path.rename(path.with_suffix(".original"))
        if defect == "symlink":
            path.symlink_to(peer)
    with pytest.raises(transport.TransportError):
        transport.load_config(config)


@pytest.mark.parametrize("line", [
    "", f"* ssh-ed25519 {PIN}", f"other ssh-ed25519 {PIN}",
    f"{ALIAS} ssh-ed25519 invalid", f"{ALIAS} ssh-ed25519 YWJj",
    f"{ALIAS} ssh-rsa {PIN}",
    f"{ALIAS} ssh-ed25519 {PIN}\n{ALIAS} ssh-ed25519 {PIN}",
])
def test_require_exact_host_pin(config, transport, ssh, line):
    Path(json.loads(config.read_text())["known_hosts_file"]).write_text(line + "\n")
    with pytest.raises(transport.TransportError):
        transport.load_config(config)
    ssh.assert_not_called()


def test_pinned_ssh_ignores_ambient_settings_and_quotes_args(config, transport, ssh, monkeypatch):
    monkeypatch.setenv("HMS_DATABASE_URL", "private-canary")
    monkeypatch.setenv("SSH_ASKPASS", "disallowed")
    cfg = transport.load_config(config)
    arg = "two words and a ' quote"
    transport.Transport(cfg).run("echo ok", arg)
    ssh.assert_called_once()
    args, opts = ssh.call_args
    argv = list(map(str, args[0]))
    assert Path(argv[0]).name == "ssh"
    assert "-F" in argv and argv[argv.index("-F") + 1] in ("/dev/null", "none")
    assert argv[argv.index("-i") + 1] == str(cfg.identity_file)
    assert f"ubuntu@{HOST}" in argv
    for setting in ("StrictHostKeyChecking=yes", "BatchMode=yes", "IdentitiesOnly=yes",
                    "IdentityAgent=none", "UpdateHostKeys=no", "HostKeyAlgorithms=ssh-ed25519",
                    "ClearAllForwardings=yes", "ForwardAgent=no", "PreferredAuthentications=publickey",
                    f"HostKeyAlias={ALIAS}", f"UserKnownHostsFile={cfg.known_hosts_file}",
                    "GlobalKnownHostsFile=/dev/null"):
        assert setting in argv or "-o" + setting in argv
    assert not opts.get("shell")
    assert opts["timeout"] > 0
    assert "HMS_DATABASE_URL" not in opts["env"]
    assert "SSH_ASKPASS" not in opts["env"]
    assert shlex.split(argv[-1])[-1] == arg
    assert b"echo ok" in opts["input"]


@pytest.mark.parametrize("failure", ["refused", "timeout", "unavailable"])
def test_remote_errors_are_sanitized(config, transport, ssh, capsys, failure):
    client = transport.Transport(transport.load_config(config))
    if failure == "refused":
        ssh.return_value = subprocess.CompletedProcess([], 255, b"private-canary", b"private-canary")
    elif failure == "timeout":
        ssh.side_effect = subprocess.TimeoutExpired("private-canary", 1)
    else:
        ssh.side_effect = OSError("private-canary")
    with pytest.raises(transport.TransportError) as error:
        client.run("echo private-canary")
    ssh.assert_called_once()
    out, err = capsys.readouterr()
    assert "private-canary" not in str(error.value) + out + err


@pytest.mark.parametrize("name", ["source.tar.gz", "images.tar.gz", "manifest.json"])
def test_bundle_upload_streams_file(config, transport, ssh, tmp_path, name):
    local = tmp_path / name
    local.write_bytes(b"synthetic-bundle-data")
    local.chmod(0o600)
    sent = []

    def capture(argv, **options):
        sent.append(options["stdin"].read())
        assert "synthetic-bundle-data" not in str(argv)
        assert not options.get("shell")
        return subprocess.CompletedProcess(argv, 0, b"", None)

    ssh.side_effect = capture
    transport.Transport(transport.load_config(config)).upload(local, BUNDLE + "/" + name)
    assert sent == [local.read_bytes()]


@pytest.mark.parametrize("remote", [
    "/tmp/images.tar.gz", "/opt/hms-bundles/main/images.tar.gz",
    BUNDLE + "/../images.tar.gz", BUNDLE + "/.env", BUNDLE + "/source.tar.gz;exit",
])
def test_upload_refuses_destinations_outside_release(config, transport, ssh, tmp_path, remote):
    local = tmp_path / "images.tar.gz"
    local.write_bytes(b"synthetic")
    local.chmod(0o600)
    with pytest.raises(transport.TransportError):
        transport.Transport(transport.load_config(config)).upload(local, remote)
    ssh.assert_not_called()


def test_python_uses_isolated_remote_interpreter(config, transport, ssh):
    result = transport.Transport(transport.load_config(config)).python("print('ok')", "arg value")
    assert result == "ok\n"
    args, opts = ssh.call_args
    assert shlex.split(args[0][-1]) == ["python3", "-I", "-B", "-", "arg value"]
    assert opts["input"] == b"print('ok')"


@pytest.mark.parametrize("defect", ["symlink", "hardlink", "empty", "writable"])
def test_upload_requires_a_safe_artifact(config, transport, ssh, tmp_path, defect):
    local = tmp_path / "manifest.json"
    local.write_bytes(b"synthetic")
    local.chmod(0o600)
    if defect == "empty":
        local.write_bytes(b"")
    elif defect == "symlink":
        local.symlink_to(local.rename(tmp_path / "other"))
    elif defect == "hardlink":
        os.link(local, tmp_path / "other")
    else:
        local.chmod(0o666)
    with pytest.raises(transport.TransportError):
        transport.Transport(transport.load_config(config)).upload(local, BUNDLE + "/manifest.json")
    ssh.assert_not_called()


@pytest.mark.parametrize("case", ["ok", "overwrite", "symlink", "shared", "truncated"])
def test_receiver_creates_new_private_files_only(config, transport, ssh, tmp_path, case):
    # Interpret only the receiver code, substituting a private directory for its filesystem root.
    remote = tmp_path / "remote"
    directory = remote / BUNDLE.lstrip("/")
    directory.mkdir(parents=True, mode=0o700)
    dest = directory / "manifest.json"
    if case == "overwrite":
        dest.write_bytes(b"existing")
    elif case == "symlink":
        directory.symlink_to(directory.rename(remote / "other"))
    elif case == "shared":
        directory.chmod(0o755)

    def receive(argv, **options):
        program, isolated, flag, source, target, size = shlex.split(argv[-1])
        assert (program, isolated, flag) == ("python3", "-I", "-c")
        assert target == BUNDLE + "/manifest.json"
        root = "os.open('/', os.O_DIRECTORY)"
        assert source.count(root) == 1
        source = source.replace(root, f"os.open({str(remote)!r}, os.O_DIRECTORY)")
        payload = options["stdin"].read()
        return run_local_python(
            [sys.executable, "-I", "-c", source, target, size],
            input=payload[:-1] if case == "truncated" else payload,
            capture_output=True, timeout=5, check=False,
        )

    ssh.side_effect = receive
    local = tmp_path / "manifest.json"
    local.write_bytes(b"synthetic")
    local.chmod(0o600)
    client = transport.Transport(transport.load_config(config))
    if case == "ok":
        client.upload(local, BUNDLE + "/manifest.json")
        assert dest.read_bytes() == local.read_bytes()
        assert dest.stat().st_mode & 0o777 == 0o600
    else:
        with pytest.raises(transport.TransportError):
            client.upload(local, BUNDLE + "/manifest.json")
        if case == "overwrite":
            assert dest.read_bytes() == b"existing"
        elif case in ("shared", "symlink"):
            assert not dest.exists()
