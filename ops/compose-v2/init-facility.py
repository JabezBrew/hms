#!/usr/bin/env python3
"""Prepare private settings for a new single-facility VPS. Never deploy or update a site."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
import secrets
import tempfile


KIT = Path(__file__).resolve().parent
PROFILES = {"outpatient": "clinic", "hospital": "hospital"}


def settings(args: argparse.Namespace) -> str:
    # These values enter .env unquoted. Exclude expansion, line breaks and comments.
    if len(args.facility_code) > 32 or not re.fullmatch(r"[A-Z0-9]+(?:[-_][A-Z0-9]+)*", args.facility_code):
        raise ValueError("Use up to 32 uppercase letters or digits with single internal dashes or underscores.")
    name = args.facility_name
    if name != name.strip() or not re.fullmatch(r"[^\W_][\w .,'&()/-]{0,99}", name):
        raise ValueError("Use a facility name of up to 100 characters with simple punctuation.")
    if (len(args.domain) > 253 or args.domain.endswith(".localhost")
            or not re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", args.domain)):
        raise ValueError("Use the lowercase DNS hostname for staff sign-in.")

    # The backup slug disallows underscores. Keep A_B and A-B distinct.
    slug = args.facility_code.lower().replace("_", "--")
    values = {
        "HMS_DEPLOYMENT_PROFILE": PROFILES[args.configuration],
        "HMS_FACILITY_CODE": args.facility_code,
        "HMS_FACILITY_NAME": name,
        "CLIENT_SLUG": slug,
        "CLIENT_NAME": name,
        "COMPOSE_PROJECT_NAME": f"hms-facility-{slug}",
        "CLIENT_DOMAIN": args.domain,
        "HMS_ENV": "production",
        "HMS_PROVISION_BASELINE": "true",
        "HMS_SEED_DEMO_DATA": "false",
        "HMS_JWT_SECRET": secrets.token_hex(64),
        "DB_PASSWORD": secrets.token_hex(32),
        "GRAFANA_ADMIN_PASSWORD": secrets.token_hex(24),
        "HMS_BOOTSTRAP_ADMIN_PASSWORD": secrets.token_hex(24),
        # Compose requires both addresses. Never reuse the example site's contacts.
        "ACME_EMAIL": "",
        "HMS_BOOTSTRAP_ADMIN_EMAIL": "",
        "HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL": "",
    }
    lines = (KIT / "env.example").read_text(encoding="utf-8").splitlines()
    lines[0] = "# Private facility settings. Complete the contact, delivery and backup fields."
    replaced = set()
    for index, line in enumerate(lines):
        key, separator, _ = line.partition("=")
        if separator and key in values:
            if key in replaced:
                raise ValueError("Duplicate field in the Compose settings template.")
            lines[index] = f"{key}={values[key]}"
            replaced.add(key)
    if replaced != values.keys():
        raise ValueError("Incomplete Compose settings template.")
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("configuration", choices=PROFILES)
    parser.add_argument("--domain", required=True)
    parser.add_argument("--facility-code", required=True)
    parser.add_argument("--facility-name", required=True)
    args = parser.parse_args()
    # The deploy and backup wrappers otherwise fall back to the old Hetzner file.
    if ("ENV_FILE" in os.environ or any(os.path.lexists(KIT.parent / kit / ".env")
            for kit in ("hetzner-v2", "free-testing", "hospital-edge"))):
        parser.error("Another deployment configuration is present. Use a clean installation directory.")
    try:
        private = settings(args)
        # Publish a complete file atomically. A racing initializer or an existing
        # destination (including a dangling symlink) must never be overwritten.
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=KIT, prefix=".env.") as pending:
            os.fchmod(pending.fileno(), 0o600)
            pending.write(private)
            pending.flush()
            os.fsync(pending.fileno())
            os.link(pending.name, KIT / ".env")
    except FileExistsError:
        parser.error("Private settings already exist. Keep the original file for upgrades.")
    except ValueError as error:
        parser.error(str(error))
    except OSError:
        parser.error("Could not create private settings. Check the installation directory.")
    print("Created ops/compose-v2/.env. Complete the contact, delivery and backup fields before deployment.")


if __name__ == "__main__":
    main()
