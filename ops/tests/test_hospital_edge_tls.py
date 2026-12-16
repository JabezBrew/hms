"""Offline trust enrollment and direct LAN proxy contracts."""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import ssl
import stat
import subprocess
import sys

import pytest


KIT = Path(__file__).resolve().parents[1] / "hospital-edge"


@pytest.fixture
def ca_export(monkeypatch):
    monkeypatch.syspath_prepend(str(KIT))
    spec = importlib.util.spec_from_file_location("edge_ca_export", KIT / "export-ca.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def certificate(*, ca=True):
    # Never persist or return the synthetic signing key.
    return subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
         "-nodes", "-keyout", os.devnull, "-days", "1", "-subj", "/CN=Synthetic",
         "-addext", f"basicConstraints=critical,CA:{'TRUE' if ca else 'FALSE'}"],
        capture_output=True, check=True,
    ).stdout


def test_public_root_export_is_exclusive_and_fingerprinted(ca_export, tmp_path):
    source = certificate()
    destination = tmp_path / "root.crt"
    fingerprint = ca_export.export_ca(destination, source)
    expected = subprocess.run(
        ["openssl", "x509", "-noout", "-sha256", "-fingerprint"],
        input=source, capture_output=True, check=True,
    ).stdout.decode().strip().split("=", 1)[1]
    assert fingerprint == expected
    assert destination.read_bytes() == source
    assert stat.S_IMODE(destination.stat().st_mode) == 0o600
    with pytest.raises(FileExistsError):
        ca_export.export_ca(destination, certificate())
    assert destination.read_bytes() == source
    alias = tmp_path / "alias"
    alias.symlink_to(destination)
    with pytest.raises(FileExistsError):
        ca_export.export_ca(alias, certificate())
    assert destination.read_bytes() == source


def test_public_root_refuses_unsafe_destination_or_content(ca_export, tmp_path):
    destination = tmp_path / "root.crt"
    source = certificate()
    der = ssl.PEM_cert_to_DER_cert(source.decode())
    forged = ssl.DER_cert_to_PEM_cert(der[:-1] + bytes([der[-1] ^ 1])).encode()
    for data in [b"", certificate(ca=False), forged, source * 2, source + b"unexpected"]:
        with pytest.raises((ValueError, subprocess.CalledProcessError)):
            ca_export.export_ca(destination, data)
        assert not list(tmp_path.iterdir())
    tmp_path.chmod(0o755)
    with pytest.raises(ValueError):
        ca_export.export_ca(destination, source)
    assert not destination.exists()


def test_export_reads_only_public_file_and_redacts_failures(ca_export, monkeypatch, tmp_path, capsys):
    marker = "synthetic-diagnostic"
    monkeypatch.setattr(ca_export, "load_config", lambda path: {})
    monkeypatch.setattr(ca_export, "compose_command", lambda config: ["docker", "compose"])
    monkeypatch.setattr(ca_export, "compose_env", lambda config: {})
    monkeypatch.setattr(sys, "argv", ["export-ca.py", str(tmp_path / "root.crt")])

    def reject(command, **kwargs):
        assert command == [
            "docker", "compose", "exec", "-T", "caddy", "cat",
            "/data/caddy/pki/authorities/local/root.crt",
        ]
        assert kwargs["capture_output"] and kwargs["check"]
        raise subprocess.CalledProcessError(1, command, stderr=marker.encode())

    monkeypatch.setattr(subprocess, "run", reject)
    assert ca_export.main() == 1
    output = capsys.readouterr()
    assert not output.out and output.err and marker not in output.err
    assert not list(tmp_path.iterdir())


def test_edge_has_only_direct_lan_tls_and_no_forwarded_authorities():
    source = (KIT / "Caddyfile").read_text()
    for setting in (
        "@outside not remote_ip {$HMS_EDGE_CADDY_CIDRS}", "respond @outside 403",
        "auto_https disable_redirects", "skip_install_trust", "https://{$CLIENT_DOMAIN}",
        "tls internal", "strict_sni_host on", "0rtt off", "protocols h1 h2 h3", "request delete",
        "request_header -X-Forwarded-*", "request_header -X-Real-IP", "request_header -CF-*",
        "request_header -Forwarded", "request_header -X-HMS-Offsite",
    ):
        assert setting in source
    assert "trusted_proxies" not in source and "acme" not in source.lower()
    assert source.index("respond @private 404") < source.index("reverse_proxy @api")


# A single networkless container, with Caddy, echo upstream and synthetic
# clients sharing loopback. No published ports, host stores or test credentials.
PROBE = r"""
cat > /tmp/echo <<'CADDY'
{
    admin off
    auto_https off
}
:8080 {
    respond `{http.request.header.X-Forwarded-For}|{http.request.header.X-Forwarded-Proto}|{http.request.header.X-Forwarded-Host}|{http.request.header.X-HMS-Offsite}|{http.request.header.X-Real-IP}|{http.request.header.CF-Connecting-IP}|{http.request.header.Forwarded}`
}
CADDY
caddy start --adapter caddyfile --config /tmp/echo >/tmp/echo.log 2>&1
caddy start --config /etc/caddy/Caddyfile >/tmp/edge.log 2>&1
root=/data/caddy/pki/authorities/local/root.crt
probe() {
    curl --disable --silent --max-time 4 --noproxy '*' --resolve hms.example.test:443:127.0.0.1 \
        --cacert "$root" --output /tmp/body --dump-header /tmp/headers \
        --write-out '%{http_code}/%{http_version}' "$@"
}
# Issuance continues asynchronously after the admin endpoint comes up.
probe --http2 --retry 3 --retry-all-errors --retry-delay 1 https://hms.example.test/api/v2/probe >/dev/null
echo transport >&2
wget --no-verbose --tries=1 --spider http://127.0.0.1:2019/config/ >/dev/null 2>&1
for version in 1.1 2 3-only; do
    result=$(probe "--http$version" -H 'X-Forwarded-For: 192.168.1.8' \
        -H 'X-Forwarded-For: invalid' -H 'X-Forwarded-Host: bad.test' -H 'X-Forwarded-Proto: http' \
        -H 'X-HMS-Offsite: false' -H 'CF-Connecting-IP: 192.168.1.8' -H 'X-Real-IP: 192.168.1.8' \
        -H 'Forwarded: for=192.168.1.8' https://hms.example.test/api/v2/probe)
    test "$result" = "200/${version%-only}"
    test "$(cat /tmp/body)" = '127.0.0.1|https|hms.example.test||||'
    grep -iq '^strict-transport-security:' /tmp/headers
done

echo routing >&2
test "$(probe --http2 --interface 127.0.0.2 -H 'X-Forwarded-For: 127.0.0.1' \
    https://hms.example.test/api/v2/probe)" = '403/2'

for path in api/v2/metrics api/v2/met%72ics api/v2/ops api/v2/ops/probe api/v2/ops%2Fprobe \
            system/ops metrics prometheus api/legacy; do
    test "$(probe --http2 "https://hms.example.test/$path")" = '404/2'
done
test "$(probe --http1.1 -H 'Host: invalid.test' https://hms.example.test/)" = '421/1.1'
echo privacy >&2
test "$(probe --http2 -H 'X-Synthetic: PRIVATE-MARKER' https://hms.example.test/PRIVATE-MARKER)" = '502/2'
grep -q '"status":502' /tmp/edge.log
if grep -qE 'PRIVATE-MARKER|"request":' /tmp/edge.log; then exit 1; fi
cat "$root"
"""


@pytest.mark.skipif(os.environ.get("HMS_RUN_EDGE_TLS_TESTS") != "1",
                    reason="Set HMS_RUN_EDGE_TLS_TESTS=1 for isolated Docker TLS checks")
def test_real_offline_proxy_and_root(ca_export, tmp_path):
    result = subprocess.run(
        ["docker", "run", "--rm", "--pull=never", "--network=none", "-i",
         "--add-host", "hms-api:127.0.0.1", "--add-host", "frontend:127.0.0.1",
         "-e", "CLIENT_DOMAIN=hms.example.test",
         "-e", "HMS_EDGE_CADDY_CIDRS=192.168.123.0/24 127.0.0.1/32",
         "-v", f"{KIT / 'Caddyfile'}:/etc/caddy/Caddyfile:ro",
         "caddy:2-alpine", "sh", "-eu"],
        env={"DOCKER_HOST": "unix:///var/run/docker.sock", "HOME": str(Path.home()),
             "PATH": os.environ.get("PATH", os.defpath)},
        input=PROBE.encode(), capture_output=True, timeout=40,
    )
    if result.returncode:
        stages = [v for v in result.stderr.splitlines() if v in (b"transport", b"routing", b"privacy")]
        stage = stages[-1].decode() if stages else "startup"
        pytest.fail(f"Isolated LAN proxy {stage} check failed")
    assert ca_export.export_ca(tmp_path / "root.crt", result.stdout)
