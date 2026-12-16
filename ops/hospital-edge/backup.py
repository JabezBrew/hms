#!/usr/bin/env python3
"""Capture an encrypted edge dump offline or sync one queued dump to S3."""
from __future__ import annotations

import fcntl
import hashlib
import os
from pathlib import Path
import re
import runpy
import shutil
import stat
import subprocess
import sys
import uuid

from edge_config import compose_command, compose_env, load_config

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT.parent))
import backup_retention as backups  # noqa: E402

ARCHIVE = re.compile(r"[0-9]{8}T[0-9]{12}Z-([a-f0-9]{64})\.dump\.age")
# A native Bech32 data part cannot contain a further separator. Never allow
# a recipient to select an age plugin binary.
BECH32 = "[023456789acdefghjklmnpqrstuvwxyz]"
RECIPIENT = re.compile(rf"age1(?:{BECH32}{{58}}|pq1{BECH32}{{1000,4000}})")
REPOSITORY = re.compile(
    r"s3:https://(?:[a-f0-9]{32}(?:\.eu|\.fedramp)?\.r2\.cloudflarestorage\.com"
    r"|s3(?:\.[a-z0-9-]+)?\.amazonaws\.com)/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]"
    r"(?:/[A-Za-z0-9_-]+)*"
)

# pg_dump identifiers stay inside the container. Bash pipefail prevents a
# successful encryption of a partial dump from completing the capture.
DUMP = ('export PGUSER="$POSTGRES_USER" PGDATABASE="$POSTGRES_DB"; '
        'exec pg_dump -Fc --no-owner --no-acl --no-password --lock-wait-timeout=3s')
PIPELINE = r"""
recipient=$1
shift
"$@" </dev/null | {
    IFS= read -r -n 5 header && [[ $header == PGDMP ]] && printf %s "$header" && cat
} | env -i PATH="$PATH" age -r "$recipient"
"""


def verify_source(config: dict) -> None:
    # The project name alone cannot distinguish a stale installation. Match
    # the running service's generated secret and the single active facility.
    probe = subprocess.run(
        [*compose_command(config), "exec", "-T", "db", "sh", "-ec",
         'printf %s "$POSTGRES_PASSWORD" | sha256sum; '
         'export PGUSER="$POSTGRES_USER" PGDATABASE="$POSTGRES_DB" '
         'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=5000"; '
         'exec psql -XqAtw -v ON_ERROR_STOP=1 "$@"', "psql",
         "-v", "facility=" + config["HMS_FACILITY_CODE"],
         "-v", "profile=" + config["HMS_DEPLOYMENT_PROFILE"]],
        input=b"""SELECT (SELECT count(*) FROM facilities) = 1
                  AND EXISTS (SELECT 1 FROM facilities WHERE is_active
                              AND code = :'facility' AND deployment_profile = :'profile');""",
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=compose_env(config),
        pass_fds=backups.lease_descriptors(), timeout=20, check=True)
    expected = hashlib.sha256(config["DB_PASSWORD"].encode()).hexdigest().encode()
    if probe.stdout.split() != [expected, b"-", b"t"]:
        raise ValueError


def check_ciphertext(path: Path) -> None:
    backups.regular(path)
    with path.open("rb") as stream:
        if stream.readline(64) != b"age-encryption.org/v1\n" or stream.read(3) != b"-> ":
            raise ValueError


def capture(directory: Path, config: dict, settings: dict, reserve: int) -> None:
    recipient = settings["AGE_RECIPIENT"]
    limit = backups.integer(settings, "BACKUP_MAX_BYTES", 32 * backups.GIB)
    # Include interrupted captures. Never retire an anchor to create room.
    used = sum(backups.regular(path).st_size for path in directory.iterdir()
               if path.name.endswith(".dump.age") or path.name.startswith(".capture-"))
    if limit <= used or shutil.disk_usage(directory).free <= reserve:
        raise ValueError
    partial = directory / (".capture-" + uuid.uuid4().hex)
    command = ["bash", "-o", "pipefail", "-c", PIPELINE, "edge-capture", recipient,
               *compose_command(config), "exec", "-T", "db", "sh", "-c", DUMP]
    try:
        backups.stream_command(command, partial, limit - used, reserve,
                               env={**compose_env(config), "LC_ALL": "C"})
        check_ciphertext(partial)
        stamp = backups.utc_now().strftime("%Y%m%dT%H%M%S%fZ")
        # One atomic publication. Only a completed stream gets a digest name.
        target = directory / f"{stamp}-{backups.digest(partial)}.dump.age"
        os.link(partial, target, follow_symlinks=False)
        partial.unlink()
        backups.fsync_directory(directory)
    finally:
        partial.unlink(missing_ok=True)
    print("Encrypted backup saved locally.")


def sync(directory: Path, owner: dict, reserve: int) -> None:
    # A WAN outage never holds the deployment or capture lease.
    lock = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_NB | fcntl.LOCK_EX)
        cloud = backups.read_env(directory.parent / "sync.env")
        if set(cloud) != {"RESTIC_REPOSITORY", "RESTIC_PASSWORD", "AWS_ACCESS_KEY_ID",
                          "AWS_SECRET_ACCESS_KEY"} or not REPOSITORY.fullmatch(cloud["RESTIC_REPOSITORY"]):
            raise ValueError
        repository = hashlib.sha256(cloud["RESTIC_REPOSITORY"].encode()).hexdigest()
        for path in sorted(directory.glob("*.dump.age")):
            match = ARCHIVE.fullmatch(path.name)
            if not match:
                raise ValueError
            size = backups.regular(path).st_size
            receipt = {"owner_uuid": owner["owner_uuid"], "repository_sha256": repository,
                       "file": path.name, "sha256": match[1], "size": size}
            marker = path.with_suffix(".age.synced.json")
            if os.path.lexists(marker):
                previous = backups.read_json(marker)
                if not backups.SHA.fullmatch(previous.pop("snapshot_id")) or previous != receipt:
                    raise ValueError
                continue
            check_ciphertext(path)
            if backups.digest(path) != match[1] or shutil.disk_usage(directory).free < reserve + size:
                raise ValueError
            # Requires exact snapshot ownership, restic check and full read-back.
            snapshot, destination = backups.offsite(path, receipt, owner, cloud, reserve)
            if destination != repository:
                raise ValueError
            backups.publish(marker, backups.canonical({**receipt, "snapshot_id": snapshot}))
            print("One encrypted backup verified offsite.")
            return
        print("No encrypted backups pending.")
    finally:
        os.close(lock)


def main() -> int:
    if len(sys.argv) != 3 or sys.argv[1] not in {"capture", "sync"}:
        print("Usage: backup.py capture|sync /absolute/private/state", file=sys.stderr)
        return 2
    action, state = sys.argv[1], Path(sys.argv[2])
    os.umask(0o077)
    # Do not inherit any deployment overrides, cloud credentials or proxy settings.
    environment = {key: os.environ[key] for key in ("PATH", "HOME")}
    os.environ.clear()
    os.environ.update(environment)
    info = state.lstat()
    if (not state.is_absolute() or state.resolve() != state or state.is_relative_to(KIT.parents[1])
            or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
            or stat.S_IMODE(info.st_mode) != 0o700):
        raise ValueError
    if action == "capture":
        # Share the existing kernel lease with deploy/restore and pass it to the
        # dump pipeline. A second capture cannot race the local byte budget.
        lease = runpy.run_path(str(KIT.parent / "deploy-lease.py"))
        os.environ[lease["LEASE_FD_VARIABLE"]] = str(lease["acquire_fd"]())
    config = load_config(KIT / ".env")
    settings = backups.read_env(state / "capture.env")
    if (set(settings) - {"AGE_RECIPIENT", "BACKUP_MAX_BYTES", "BACKUP_RESERVE_BYTES"}
            or not RECIPIENT.fullmatch(settings["AGE_RECIPIENT"])):
        raise ValueError
    reserve = backups.integer(settings, "BACKUP_RESERVE_BYTES", 10 * backups.GIB)
    directory = state / "spool"
    # Never adopt pre-existing ciphertext if its original owner is unknown.
    if os.path.lexists(directory) and not os.path.lexists(directory / backups.OWNER_FILE):
        raise ValueError
    site = (config["CLIENT_DOMAIN"], config["HMS_FACILITY_CODE"], settings["AGE_RECIPIENT"])
    scope = {"client_slug": hashlib.sha256(backups.canonical(site)).hexdigest()[:32],
             "compose_project": config["COMPOSE_PROJECT_NAME"]}
    if action == "capture":
        verify_source(config)
    owner = backups.directory_owner(directory, scope, create=action == "capture")
    if action == "capture":
        capture(directory, config, settings, reserve)
    else:
        sync(directory, owner, reserve)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        # Child diagnostics and exception strings may contain private settings.
        print("Edge backup failed. Check configuration, leases, capacity and job dependencies.",
              file=sys.stderr)
        sys.exit(1)
