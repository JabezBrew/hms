"""Private, explicitly pinned Oracle SSH transport. Never discover peers or enroll keys."""
from __future__ import annotations

import base64
from dataclasses import dataclass
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess


class TransportError(RuntimeError):
    """Only sanitized, operator-facing diagnostics may cross this boundary."""


@dataclass(frozen=True)
class Config:
    host: str
    identity_file: Path
    known_hosts_file: Path
    host_key_alias: str
    user: str = "ubuntu"
    domain: str = "staging.thehms.systems"
    public: bool = False
    env_file: str = "/opt/hms-private/free-testing.env"
    stage_tool: str = "/opt/hms/ops/free-testing/stage-release.py"


def _object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise TransportError("Duplicate Oracle configuration field.")
    return result


def _local_file(path, *, private=True) -> Path:
    path = Path(path)
    if path.parts and path.parts[0] == "~":
        path = path.expanduser()
    # SSH expands tokens in path options. Admit literal, single-path values only.
    if not path.is_absolute() or ".." in path.parts:
        raise TransportError("Use absolute or home-relative Oracle file paths without special characters.")
    path = path.parent.resolve(strict=True) / path.name
    if not re.fullmatch(r"/[A-Za-z0-9_./+-]+", str(path)):
        raise TransportError("Use literal Oracle file paths without special characters.")
    info = path.lstat()
    parent = path.parent.stat()
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid()
            or not info.st_size or info.st_size > 65536 or info.st_mode & (0o7177 if private else 0o7133)
            or parent.st_uid != os.geteuid() or parent.st_mode & 0o022):
        raise TransportError("Check Oracle file ownership and permissions. Use private directories and mode 0600.")
    return path


def _safe_remote(path: str, suffix: str) -> bool:
    return (path.startswith("/opt/") and path.endswith(suffix)
            and all(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*", p) for p in path.split("/")[2:]))


def load_config(path=None) -> Config:
    """Load an operator-only JSON file. No shell variables or SSH aliases are evaluated."""
    try:
        source = _local_file(path if path is not None else Path.home() / ".config/hms/oracle.json")
        data = json.loads(source.read_text(encoding="utf-8"), object_pairs_hook=_object)
        if not isinstance(data, dict) or not all(
                isinstance(v, bool) if k == "public" else isinstance(v, str) for k, v in data.items()):
            raise TransportError("Expected Oracle configuration strings and a boolean public flag.")
        data["identity_file"] = _local_file(data["identity_file"])
        data["known_hosts_file"] = _local_file(data["known_hosts_file"], private=False)
        cfg = Config(**data)
        if ipaddress.IPv4Address(cfg.host) not in ipaddress.IPv4Network("100.64.0.0/10"):
            raise TransportError("Use the verified Tailscale IPv4 address of the Oracle host.")
        if cfg.user == "root" or not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", cfg.user):
            raise TransportError("Use a non-root Oracle operator account.")
        label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        if (len(cfg.domain) > 253 or not re.fullmatch(rf"(?:{label}\.)+[a-z]{{2,63}}", cfg.domain)
                or not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{0,127}", cfg.host_key_alias)
                or not _safe_remote(cfg.env_file, ".env")
                or not _safe_remote(cfg.stage_tool, "/ops/free-testing/stage-release.py")):
            raise TransportError("Check the Oracle domain, host-key alias and absolute /opt paths.")
        lines = cfg.known_hosts_file.read_text(encoding="ascii").splitlines()
        fields = lines[0].split()
        if len(lines) != 1 or len(fields) < 3 or fields[:2] != [cfg.host_key_alias, "ssh-ed25519"]:
            raise TransportError("Pin one verified Ed25519 host key under the configured alias.")
        key = base64.b64decode(fields[2], validate=True)
        if key[:-32] != b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20":
            raise TransportError("Invalid Oracle Ed25519 host key.")
        return cfg
    except (OSError, ValueError, TypeError, KeyError, IndexError, RecursionError):
        raise TransportError("Check ~/.config/hms/oracle.json and the private SSH files against config.example.") from None


# The remote parent and revision directories must already exist. Refuse symlinks
# and overwrites even if a path changes between preparation and the upload.
_RECEIVE = """
import os, shutil, sys
from pathlib import Path
target = Path(sys.argv[1])
fd = os.open('/', os.O_DIRECTORY)
for name in target.parts[1:-1]:
    fd = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
    st = os.fstat(fd)
    if st.st_mode & 0o022 or st.st_uid not in (0, os.geteuid()):
        sys.exit(1)
if st.st_uid != os.geteuid() or st.st_mode & 0o077:
    sys.exit(1)
flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW
with os.fdopen(os.open(target.name, flags, 0o600, dir_fd=fd), 'wb') as out:
    shutil.copyfileobj(sys.stdin.buffer, out, 1024 * 1024)
    if out.tell() != int(sys.argv[2]):
        sys.exit(1)
"""


class Transport:
    def __init__(self, cfg: Config):
        self.cfg = cfg

    def _ssh(self, command, **source) -> str:
        cfg = self.cfg
        # -F ignores both the old local staging aliases and system-wide defaults.
        options = [
            "BatchMode=yes", "ConnectTimeout=15", "ServerAliveInterval=30", "ServerAliveCountMax=4",
            "IdentitiesOnly=yes", "IdentityAgent=none", "PreferredAuthentications=publickey",
            "StrictHostKeyChecking=yes", "UpdateHostKeys=no", "HostKeyAlgorithms=ssh-ed25519",
            "GlobalKnownHostsFile=/dev/null", f"UserKnownHostsFile={cfg.known_hosts_file}",
            f"HostKeyAlias={cfg.host_key_alias}", "ClearAllForwardings=yes", "ForwardAgent=no",
        ]
        args = ["/usr/bin/ssh", "-F", "/dev/null", "-T", "-i", str(cfg.identity_file)]
        for option in options:
            args.extend(("-o", option))
        args.extend(("--", f"{cfg.user}@{cfg.host}", shlex.join(command)))
        try:
            result = subprocess.run(args, **source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    timeout=7200, check=False, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
            if result.returncode:
                raise TransportError("Oracle SSH or remote operation failed. Check host pin and release state before retrying.")
            return result.stdout.decode("utf-8")
        except (OSError, subprocess.SubprocessError, ValueError):
            raise TransportError("Oracle transport interrupted. Verify remote state before retrying.") from None

    def run(self, script: str, *args: str) -> str:
        return self._ssh(["sh", "-s", "--", *args], input=script.encode())

    def python(self, script: str, *args: str) -> str:
        return self._ssh(["python3", "-I", "-B", "-", *args], input=script.encode())

    def upload(self, local: Path, remote: str) -> None:
        if (not re.fullmatch(r"/opt/hms-bundles/[0-9a-f]{40}/(?:manifest\.json|(?:images|source)\.tar\.gz)", remote)
                or Path(local).name != Path(remote).name):
            raise TransportError("Invalid Oracle bundle destination.")
        try:
            with os.fdopen(os.open(local, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
                info = os.fstat(stream.fileno())
                if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not info.st_size
                        or info.st_uid != os.geteuid() or info.st_mode & 0o022):
                    raise TransportError("Unsafe local release artifact.")
                self._ssh(["python3", "-I", "-c", _RECEIVE, remote, str(info.st_size)], stdin=stream)
        except OSError:
            raise TransportError("Cannot read the local release artifact.") from None
