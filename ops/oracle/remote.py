"""Sent over pinned SSH to python3 -I -. Only scalar evidence leaves the host."""
from __future__ import annotations

import contextlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from urllib.parse import urlsplit


def require(condition):
    if not condition:
        raise RuntimeError("Oracle release verification failed.")


def fetch(url):
    # No redirect following, ambient proxies, cookies or credentials.
    target = urlsplit(url)
    if target.scheme == "https":
        connection = http.client.HTTPSConnection(target.hostname, timeout=10)
    else:
        require(target.scheme == "http" and target.hostname == "127.0.0.1")
        connection = http.client.HTTPConnection(target.hostname, target.port, timeout=10)
    try:
        connection.request("GET", target.path, headers={"Cache-Control": "no-cache"})
        response = connection.getresponse()
        body = response.read(16385) if target.path == "/build-info.json" and response.status == 200 else b""
        require(len(body) <= 16384)
        return response.status, response.getheader("Location", ""), body
    finally:
        connection.close()


def unique(items):
    result = dict(items)
    require(len(result) == len(items))
    return result


def probe(base, access_host, revision):
    routes = ("/api/v2/health/ready", "/build-info.json", "/api/v2/auth/me", "/api/v2/patients")
    if access_host is not None:
        require(re.fullmatch(r"[a-z0-9-]+\.cloudflareaccess\.com", access_host))
        for path in ("/", *routes):
            status, location, _ = fetch(base + path)
            require(status == 302 and location.startswith("https://" + access_host + "/"))
        return
    for path in routes:
        status, _, body = fetch(base + path)
        require(status == (401 if path in routes[2:] else 200))
        if path == "/build-info.json":
            try:
                info = json.loads(body, object_pairs_hook=unique)
            except (ValueError, RecursionError):
                raise RuntimeError("Invalid build identity.") from None
            require(isinstance(info, dict) and info.get("commit") == revision and info.get("mode") == "production")


def log_counts(container_ids):
    counts = dict(error=0, warning=0, other=0)
    for identifier in container_ids:
        require(re.fullmatch(r"[0-9a-f]{64}", identifier))
        result = subprocess.run(["docker", "logs", "--tail", "200", identifier],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)
        require(result.returncode == 0)
        for line in result.stdout.splitlines()[-200:]:
            try:
                record = json.loads(line)
                level = record.get("level") if isinstance(record, dict) else None
            except (ValueError, RecursionError):
                level = line.split(maxsplit=1)[0].decode("ascii", "ignore") if line.strip() else ""
            token = level.upper() if isinstance(level, str) else ""
            counts["error" if token == "ERROR" else "warning" if token in ("WARN", "WARNING") else "other"] += 1
    return counts


def rollback_target(plan, receipts, latest, revision, exposure):
    key = plan["rollback"]
    require(not plan["blocked"] and key and key != plan["current"] and key in receipts and key in latest)
    current = receipts[plan["current"]]["manifest"]
    previous = receipts[key]["manifest"]
    require(previous["schema_epoch"] == current["schema_epoch"] and previous["revision"] != current["revision"])
    require(revision in ("auto", previous["revision"]) and latest[key]["exposure"] == exposure
            and latest[key]["tunnel"] is True)
    return key


def trusted(path):
    require(path.is_absolute() and path.resolve(strict=True) == path)
    for entry in (path, *path.parents):
        info = entry.lstat()
        require(info.st_uid in (0, os.geteuid()) and not info.st_mode & 0o022)
    return path


def existing_ledger(lease):
    # A status request must never bootstrap directories, import old fences or
    # initialize the writer lease. Lock the existing canonical inode only.
    path = trusted(lease.LEASE_PATH)
    require(path.is_file())
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        lease.verify_fd(fd)
        parent = path.parent / "prebuilt"
        project = parent / "hms-free-test"
        state = project / "releases"
        for entry in (parent, project, state, state / "receipts", state / "events"):
            info = entry.lstat()
            require(entry.is_dir() and not entry.is_symlink() and info.st_uid == os.geteuid()
                    and info.st_mode & 0o7777 == 0o700)
        return state, fd
    except BaseException:
        os.close(fd)
        raise


def controls(stage, *, read_only=False):
    # The operator pins this installed tooling directory separately from the bundle.
    require(stage.name == "stage-release.py" and stage.is_file() and stage.parent.name == "free-testing"
            and stage.parent.parent.name == "ops")
    root = trusted(stage).parents[2]
    for filename in ("deploy-lease.py", "prebuilt_state.py", "prebuilt_release.py", "prebuilt_retention.py"):
        require(trusted(root / "ops" / filename).is_file())
    spec = importlib.util.spec_from_file_location("oracle_retention", root / "ops/prebuilt_retention.py")
    retention = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(retention)
    lease = retention.load_module("oracle_lease", "deploy-lease.py")
    if read_only:
        state, fd = existing_ledger(lease)
    else:
        fd = lease.acquire_fd()
    os.environ[lease.LEASE_FD_VARIABLE] = str(fd)
    retention.prebuilt.hold_inherited_lease(root)
    retention.require_local_docker()
    if not read_only:
        state = retention.state_helper.state_directory(root) / "releases"
        require(retention.ledger_directory(root, state))
    return root, retention, state, fd


def verify_inventory(root, bundle):
    # Reject untracked Compose/Python overrides before executing a retained tree.
    require(not os.path.lexists(root / ".git"))
    with tarfile.open(bundle / "source.tar.gz", "r:gz") as source:
        expected = {member.name.rstrip("/") for member in source}
    for path in root.rglob("*"):
        require(not path.is_symlink() and str(path.relative_to(root)) in expected)


def anchor(retention, receipt, event, exposure, *, read_only=False):
    require(event["exposure"] == exposure and event["tunnel"] is True)
    value = (retention.verify_anchor(receipt, event, verify_source=False) if read_only
             else retention.verify_anchor(receipt, event))
    revision = value["revision"]
    root = trusted(Path(event["verified_root"]))
    bundle = trusted(Path(event["bundle"]))
    require(root == Path("/opt/hms-releases") / revision and bundle == Path("/opt/hms-bundles") / revision)
    if read_only:
        return root, bundle, value
    verify_inventory(root, bundle)
    required = {"ops/compose-v2/backup-postgres.sh", "ops/backup_retention.py",
                "ops/deploy-lease.py", "ops/prebuilt_retention.py"}
    retention.prebuilt.verify_source(bundle, value, root, extra_controls=required)
    return root, bundle, value


def pinned_backup(source, manifest, env, fd):
    backup_env = dict(env, COMPOSE_FILES=f"{source}/ops/compose-v2/compose.yml {source}/ops/free-testing/compose.yml",
                      HMS_BUILD_SHA=manifest["revision"], BACKUP_PIN="true")
    subprocess.run(["/bin/sh", "ops/compose-v2/backup-postgres.sh"], cwd=source, env=backup_env,
                   pass_fds=(fd,), check=True, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def cleanup(root, retention, state, current, receipts, latest, exposure, digest):
    plan = retention.plan(root, state)
    require(plan["current"] == current)
    if plan["blocked"]:
        require(digest == "auto")
        return {"blocked": True, "tags": [], "digest": None}
    # An image match alone does not prove the retained release can be run.
    key = rollback_target(plan, receipts, latest, "auto", exposure)
    anchor(retention, receipts[key], latest[key], exposure)
    tags = [item["ref"] for item in plan["proposals"]]
    if digest != "auto":
        require(digest == plan["digest"] and tags)
        # The retention helper recomputes the plan and rechecks references
        # under this same lease. Keep its CLI output out of the JSON response.
        with contextlib.redirect_stdout(None):
            retention.apply(root, state, digest)
    return {"blocked": False, "tags": tags, "digest": plan["digest"]}


def execute(action, revision, stage, env_file, domain, exposure):
    require(action in ("status", "verify", "backup", "rollback", "logs", "cleanup")
            and exposure in ("access", "public"))
    require(revision == "auto" or (action in ("verify", "rollback") and re.fullmatch(r"[a-f0-9]{40}", revision))
            or (action == "cleanup" and re.fullmatch(r"[a-f0-9]{64}", revision)))
    require(re.fullmatch(r"[a-z0-9.-]+", domain))
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH="/usr/local/bin:/usr/bin:/bin", HOME=str(Path.home()), PYTHONDONTWRITEBYTECODE="1")
    sys.dont_write_bytecode = True
    read_only = action in ("status", "logs")
    root, retention, state, fd = controls(Path(stage), read_only=read_only)
    values = retention.prebuilt.read_env(trusted(Path(env_file)))
    require(values["CLIENT_DOMAIN"] == domain)
    current, receipts, latest, _ = retention.read_ledger(state)
    key = current["receipt"]
    require(current["event"] == retention.event_name(latest[key]))
    containers = retention.all_containers()
    retention.require_running_current(receipts[key], containers)
    source, bundle, manifest = anchor(retention, receipts[key], latest[key], exposure, read_only=read_only)
    if action in ("backup", "rollback", "cleanup"):
        for item in containers:
            labels = item["Config"]["Labels"] or {}
            if (labels.get("com.docker.compose.project") == retention.prebuilt.PROJECT
                    and labels.get("com.docker.compose.service") == "hms-migrator"):
                require(item["State"]["Running"] is False)
    if action == "cleanup":
        return cleanup(root, retention, state, key, receipts, latest, exposure, revision)
    active_source, active_manifest = source, manifest
    if action == "rollback":
        plan = retention.plan(root, state)
        require(plan["current"] == key)
        key = rollback_target(plan, receipts, latest, revision, exposure)
        source, bundle, manifest = anchor(retention, receipts[key], latest[key], exposure)
    require(revision in ("auto", manifest["revision"]))
    result = {key: manifest[key] for key in ("revision", "schema_epoch")}
    if action in ("backup", "rollback"):
        require(retention.prebuilt.seed_settings(values) == ("false", "off"))
        retention.prebuilt.verify_environment(source, values, manifest)
        env = dict(os.environ, ENV_FILE=env_file, BACKUP_DIR=str(state.parent / "backups"),
                   HMS_SEED_DEMO_DATA="false", HMS_DEMO_SEED_PROFILE="off")
        # Earlier verified releases ran the backup gate only in production.
        # Use the active tree's backup under this same lease before switching.
        if action == "backup" or not (source / "ops/oracle/remote.py").is_file():
            pinned_backup(active_source, active_manifest, env, fd)
        if action == "rollback":
            command = ["/bin/sh", "ops/free-testing/deploy.sh"]
            if exposure == "public":
                command.append("--public")
            command.extend(["--prebuilt-bundle", str(bundle)])
            subprocess.run(command, cwd=source, env=env, pass_fds=(fd,), check=True,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            pointer, recorded, events, _ = retention.read_ledger(state)
            require(pointer["receipt"] == key and pointer["event"] == retention.event_name(events[key])
                    and events[key]["exposure"] == exposure)
            retention.require_running_current(recorded[key], retention.all_containers())
    if action in ("verify", "rollback"):
        port = values["HMS_TEST_HTTP_PORT"]
        require(re.fullmatch("[0-9]{1,5}", port) and 1024 <= int(port) <= 65535)
        probe("http://127.0.0.1:" + port, None, manifest["revision"])
        probe("https://" + domain, values["HMS_TEST_ACCESS_TEAM_DOMAIN"] if exposure == "access" else None,
              manifest["revision"])
    if action == "logs":
        ids = []
        for item in containers:
            labels = item["Config"]["Labels"] or {}
            if (labels.get("com.docker.compose.project") == retention.prebuilt.PROJECT
                    and labels.get("com.docker.compose.service") in ("hms-api", "hms-worker")
                    and labels.get("com.docker.compose.oneoff") == "False" and item["State"]["Running"]):
                ids.append(item["Id"])
        require(len(ids) == 2)
        result["counts"] = log_counts(ids)
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(execute(*sys.argv[1:])))
    except Exception:
        raise SystemExit("Oracle operation could not be verified. Inspect the host privately.") from None
