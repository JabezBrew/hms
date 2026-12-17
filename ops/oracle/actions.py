"""Operator commands for an existing, verified Oracle deployment."""
from __future__ import annotations

import json
from pathlib import Path
import re

from transport import Transport

ACTIONS = ("status", "verify", "logs", "backup", "rollback", "cleanup")
REVISION = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"[0-9a-f]{64}")
LEVELS = ("error", "warning", "other")


def unique(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError
    return result


def show_cleanup(value, expected):
    if not isinstance(value, dict) or set(value) != {"blocked", "tags", "digest"}:
        raise ValueError
    if value["blocked"] is True:
        if expected or value["tags"] != [] or value["digest"] is not None:
            raise ValueError
        print("Cleanup blocked. Preserve all images until a compatible rollback is verified.")
        return
    tags, digest = value["tags"], value["digest"]
    if (value["blocked"] is not False or not DIGEST.fullmatch(digest)
            or not isinstance(tags, list) or len(tags) > 8192 or len(set(tags)) != len(tags)
            or any(not re.fullmatch(r"hms-prebuilt-(rust|frontend):[a-f0-9]{40}", tag) for tag in tags)
            or (expected and (expected != digest or not tags))):
        raise ValueError
    if expected:
        print(f"Removed {len(tags)} reviewed image tags.")
    elif tags:
        print("Obsolete image tags eligible for removal", *tags, sep="\n")
        print(f"After review, run ./deploy cleanup --apply {digest}")
    else:
        print("No obsolete image tags eligible for removal.")


def run(cfg, action: str, revision: str | None = None) -> None:
    expected = DIGEST if action == "cleanup" else REVISION
    if action not in ACTIONS or (revision is not None and
            (action not in ("verify", "rollback", "cleanup") or not isinstance(revision, str)
             or not expected.fullmatch(revision))):
        raise RuntimeError("Invalid Oracle action or full commit identity.")
    script = Path(__file__).with_name("remote.py").read_text(encoding="utf-8")
    output = Transport(cfg).python(script, action, revision or "auto", str(cfg.stage_tool),
                                   str(cfg.env_file), cfg.domain, "public" if cfg.public else "access")
    # Display only bounded fields. Never echo arbitrary remote output or logs.
    try:
        value = json.loads(output, object_pairs_hook=unique)
        if action == "cleanup":
            return show_cleanup(value, revision)
        keys = {"revision", "schema_epoch"}
        if action == "logs":
            keys.add("counts")
            counts = value["counts"]
            if (not isinstance(counts, dict) or set(counts) != set(LEVELS)
                    or any(type(v) is not int or v < 0 for v in counts.values())
                    or sum(counts.values()) > 400):
                raise ValueError
        if (not isinstance(value, dict) or set(value) != keys
                or not REVISION.fullmatch(value["revision"])
                or not re.fullmatch(r"[0-9]{12}", value["schema_epoch"])
                or (revision and revision != value["revision"])):
            raise ValueError
    except (KeyError, TypeError, ValueError, RecursionError):
        raise RuntimeError("Oracle response was invalid or did not match the expected revision.") from None
    print(f"Oracle {action} OK. Running {value['revision']} (schema epoch {value['schema_epoch']}).")
    if action == "logs":
        print("Recent API and worker lines, up to 200 per service. " +
              ", ".join(f"{key}={counts[key]}" for key in LEVELS))
