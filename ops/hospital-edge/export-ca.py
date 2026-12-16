#!/usr/bin/env python3
"""Export the running LAN proxy's public trust anchor for managed enrollment."""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile

from edge_config import ConfigError, compose_command, compose_env, load_config

KIT = Path(__file__).resolve().parent
ROOT_CERT = "/data/caddy/pki/authorities/local/root.crt"


def public_root() -> bytes:
    config = load_config(KIT / ".env")
    result = subprocess.run(
        [*compose_command(config), "exec", "-T", "caddy", "cat", ROOT_CERT],
        env=compose_env(config), stdin=subprocess.DEVNULL, capture_output=True,
        check=True, timeout=20,
    )
    return result.stdout


def openssl(*args: str, data: bytes) -> bytes:
    return subprocess.run(
        ["openssl", *args], input=data, capture_output=True, check=True, timeout=10,
    ).stdout


def export_ca(target: Path, source: bytes) -> str:
    directory = target.parent.resolve(strict=True)
    info = directory.stat()
    if (not target.is_absolute() or directory.is_relative_to(KIT.parents[1])
            or info.st_uid != os.geteuid() or info.st_mode & 0o077):
        raise ValueError("Use an absolute path in a private directory outside the checkout")

    # Canonical round-trip rejects appended keys, bundles and stray diagnostics.
    der = openssl("x509", "-outform", "DER", data=source)
    pem = ssl.DER_cert_to_PEM_cert(der).encode("ascii")
    if pem != source:
        raise ValueError("Expected exactly one public certificate")
    constraints = openssl("x509", "-noout", "-ext", "basicConstraints", data=pem)
    if b"CA:TRUE" not in constraints:
        raise ValueError("Expected a CA certificate")

    with tempfile.NamedTemporaryFile(dir=directory) as temporary:
        temporary.write(pem)
        temporary.flush()
        # Use only this certificate as the trust anchor. Check validity and
        # self-signature before publishing, without touching any trust store.
        openssl("verify", "-check_ss_sig", "-trusted", temporary.name, data=pem)
        os.fsync(temporary.fileno())
        os.link(temporary.name, directory / target.name)  # Never replace an existing file.
    return hashlib.sha256(der).digest().hex(":").upper()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="new file in an existing private directory")
    args = parser.parse_args()
    try:
        fingerprint = export_ca(args.destination, public_root())
    except (ConfigError, OSError, ValueError, subprocess.SubprocessError):
        print("LAN root export failed. Check configuration, Caddy, OpenSSL and destination.", file=sys.stderr)
        return 1
    print(f"LAN root SHA-256 fingerprint {fingerprint}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
