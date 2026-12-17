#!/usr/bin/env python3
"""Create or check a private Hospital Edge configuration without echoing its values."""
from __future__ import annotations

import argparse
import getpass
import ipaddress
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import tempfile
import warnings

KIT = Path(__file__).resolve().parent
PRIVATE_FILE = KIT / ".env"
MAX_FILE_BYTES = 8192
MAX_URL_BYTES = 2048
RFC1918 = tuple(ipaddress.IPv4Network(cidr) for cidr in
                ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
# The proxy, frontend and database bridges occupy this contiguous block.
BRIDGES = ipaddress.IPv4Network("172.30.241.0/27")
SECRET_BYTES = {"DB_PASSWORD": 32, "HMS_JWT_SECRET": 64, "HMS_BOOTSTRAP_ADMIN_PASSWORD": 24}
# These are the same two new-install choices as the single-VM Compose kit.
PROFILES = {"outpatient": "clinic", "hospital": "hospital"}
INPUTS = {
    "HMS_BUILD_SHA", "CLIENT_DOMAIN", "HMS_FACILITY_CODE", "HMS_FACILITY_NAME", "HMS_DEPLOYMENT_PROFILE",
    "HMS_EDGE_LAN_IP", "HMS_EDGE_ONSITE_CIDRS", "HMS_EDGE_RAM_GIB", "HMS_REDIS_ADDR",
    "HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL", "HMS_EDGE_WEBHOOK_IP", *SECRET_BYTES,
}


class ConfigError(Exception):
    """Only fixed, non-sensitive diagnostics may reach the operator."""


def hostname(value: str) -> bool:
    return bool(len(value) <= 247 and not value.endswith(".localhost") and re.fullmatch(
        r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", value))


def webhook_host(url: str, domain: str) -> str:
    # A narrow grammar avoids discrepancies between URL, Compose and hosts-file parsers.
    match = re.fullmatch(r"https://([a-z0-9.-]+)(?::443)?(/[a-zA-Z0-9._~/-]*)?", url)
    if (len(url) > MAX_URL_BYTES or not match or not hostname(match[1]) or match[1] == domain
            or any(component in (".", "..") for component in (match[2] or "").split("/"))):
        raise ConfigError("Use a separate HTTPS delivery hostname and a simple path on port 443.")
    return match[1]


def lan_ranges(lan_ip: str, onsite: str, webhook_ip: str) -> str:
    parts = onsite.split(",")
    if not 1 <= len(parts) <= 64 or parts != sorted(parts):
        raise ConfigError("Use one to 64 explicit, sorted onsite CIDRs.")
    try:
        address = ipaddress.IPv4Address(lan_ip)
        delivery = ipaddress.IPv4Address(webhook_ip)
        networks = [ipaddress.IPv4Network(part, strict=True) for part in parts]
    except ValueError:
        raise ConfigError("Use IPv4 host addresses and canonical onsite CIDRs.") from None
    for index, network in enumerate(networks):
        if (str(network) != parts[index] or network.prefixlen < 16
                or not any(network.subnet_of(block) for block in RFC1918)
                or network.overlaps(BRIDGES) or any(network.overlaps(n) for n in networks[:index])):
            raise ConfigError("Use nonoverlapping private /16 to /32 networks outside the Docker bridges.")
    if not any(address in network and network.prefixlen <= 30
               and address not in (network.network_address, network.broadcast_address)
               for network in networks):
        raise ConfigError("Select a usable LAN host in an explicit onsite subnet.")
    # A delivery endpoint may reside on a separate management VLAN. Never add
    # its address to the facility's clinical access policy implicitly.
    if (delivery == address or delivery in BRIDGES or not any(delivery in block for block in RFC1918)
            or any(n.prefixlen <= 30 and delivery in (n.network_address, n.broadcast_address)
                   for n in (*networks, *RFC1918))):
        raise ConfigError("Select a distinct private delivery host outside the Docker bridges.")
    return " ".join(parts)


def postgres_size(mib: int) -> str:
    return f"{mib // 1024}GB" if mib % 1024 == 0 else f"{mib}MB"


def complete_config(inputs: dict[str, str]) -> dict[str, str]:
    if set(inputs) != INPUTS:
        raise ConfigError("Missing or unsupported configuration fields.")
    if inputs["HMS_DEPLOYMENT_PROFILE"] not in PROFILES.values():
        raise ConfigError("Hospital Edge supports only clinic and hospital profiles.")
    domain = inputs["CLIENT_DOMAIN"]
    if not hostname(domain):
        raise ConfigError("Use a lowercase facility DNS hostname.")
    if not re.fullmatch(r"[0-9a-f]{40}", inputs["HMS_BUILD_SHA"]) or inputs["HMS_BUILD_SHA"] == "0" * 40:
        raise ConfigError("Supply the full lowercase release commit.")
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9_-]{0,31}", inputs["HMS_FACILITY_CODE"]):
        raise ConfigError("Use a short uppercase facility code.")
    name = inputs["HMS_FACILITY_NAME"]
    if name != name.strip() or not re.fullmatch(r"[^\W_][\w .,'&()/-]{0,99}", name):
        raise ConfigError("Use a facility name of up to 100 characters with simple punctuation.")
    if inputs["HMS_REDIS_ADDR"] not in ("", "redis:6379"):
        raise ConfigError("Only the optional bundled Redis profile is supported.")
    if not re.fullmatch(r"8|9|1[0-6]", inputs["HMS_EDGE_RAM_GIB"]):
        raise ConfigError("Select 8 to 16 whole GiB of installed RAM.")
    ram = int(inputs["HMS_EDGE_RAM_GIB"])
    for key, size in SECRET_BYTES.items():
        if not re.fullmatch(rf"[0-9a-f]{{{2 * size}}}", inputs[key]) or len(set(inputs[key])) == 1:
            raise ConfigError("Use the generated private secrets.")
    return {
        **inputs,
        "COMPOSE_PROJECT_NAME": "hms-hospital-edge",
        "ACME_EMAIL": "unused@example.invalid",  # Required by base interpolation only.
        "HMS_BOOTSTRAP_ADMIN_EMAIL": "admin@" + domain,
        "HMS_BOOTSTRAP_ADMIN_NAME": "HMS Administrator",
        "HMS_EDGE_WEBHOOK_HOST": webhook_host(inputs["HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL"], domain),
        "HMS_EDGE_CADDY_CIDRS": lan_ranges(inputs["HMS_EDGE_LAN_IP"], inputs["HMS_EDGE_ONSITE_CIDRS"],
                                           inputs["HMS_EDGE_WEBHOOK_IP"]),
        "POSTGRES_MEM_LIMIT": f"{ram * 512}m",
        "POSTGRES_SHARED_BUFFERS": postgres_size(ram * 256),
        "POSTGRES_EFFECTIVE_CACHE_SIZE": postgres_size(ram * 512),
    }


def load_config(path: Path) -> dict[str, str]:
    """Read once from the checked descriptor. Never source or interpolate this file."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
                    or info.st_uid != os.geteuid() or info.st_nlink != 1):
                raise ConfigError("Require an operator-owned, mode-0600 regular file with one link.")
            data = stream.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise ConfigError("Private configuration exceeds the size limit.")
        config = {}
        for line in data.decode("utf-8").split("\n"):
            if not line or line.startswith("#"):
                continue
            key, separator, value = line.partition("=")
            if not separator or key in config:
                raise ConfigError("Malformed or duplicate private configuration field.")
            config[key] = value
    except (OSError, UnicodeError):
        raise ConfigError("Cannot read the private configuration safely.") from None
    expected = complete_config({k: v for k, v in config.items() if k in INPUTS})
    if config != expected:
        raise ConfigError("Unexpected or inconsistent private configuration fields.")
    return config


def compose_command(config: dict[str, str], override: Path | None = None) -> list[str]:
    # Compose must consume precisely the validated snapshot passed via compose_env.
    command = ["docker", "compose", "--env-file", os.devnull, "-p", config["COMPOSE_PROJECT_NAME"],
               "-f", str(KIT.parent / "compose-v2" / "compose.yml"), "-f", str(KIT / "compose.yml")]
    if override is not None:
        command.extend(["-f", str(override)])
    if config["HMS_REDIS_ADDR"]:
        command.extend(["--profile", "redis-scale"])
    return command


def compose_env(config: dict[str, str]) -> dict[str, str]:
    # Ignore ambient Compose profiles, remote contexts and application overrides.
    return {**config, "PATH": os.environ.get("PATH", os.defpath), "HOME": str(Path.home()),
            "DOCKER_HOST": "unix:///var/run/docker.sock"}


def read_webhook() -> str:
    if sys.stdin.isatty():
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            return getpass.getpass("Private account delivery HTTPS URL: ")
    return sys.stdin.buffer.read(MAX_URL_BYTES + 2).decode("ascii").removesuffix("\n")


def initialize(args: argparse.Namespace) -> None:
    config = complete_config({
        "HMS_BUILD_SHA": args.build_sha,
        "HMS_DEPLOYMENT_PROFILE": PROFILES[args.configuration],
        "CLIENT_DOMAIN": args.domain,
        "HMS_FACILITY_CODE": args.facility_code,
        "HMS_FACILITY_NAME": args.facility_name,
        "HMS_EDGE_LAN_IP": args.lan_ip,
        "HMS_EDGE_ONSITE_CIDRS": ",".join(sorted(args.onsite_cidr)),
        "HMS_EDGE_RAM_GIB": args.ram_gib,
        "HMS_REDIS_ADDR": "redis:6379" if args.redis else "",
        "HMS_EDGE_WEBHOOK_IP": args.webhook_ip,
        "HMS_ACCOUNT_SETUP_DELIVERY_WEBHOOK_URL": read_webhook(),
        **{key: secrets.token_hex(size) for key, size in SECRET_BYTES.items()},
    })
    # Publish only a complete file. An existing file or symlink is never replaced.
    with tempfile.NamedTemporaryFile(dir=KIT, prefix=".env.", mode="w", encoding="utf-8") as tmp:
        os.fchmod(tmp.fileno(), 0o600)
        tmp.writelines(f"{key}={value}\n" for key, value in config.items())
        tmp.flush()
        os.fsync(tmp.fileno())
        os.link(tmp.name, PRIVATE_FILE)
    directory = os.open(KIT, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


class PrivateParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        self.exit(2, "Invalid options. See --help. Supply the private URL only via stdin or prompt.\n")


def main() -> int:
    parser = PrivateParser(description=__doc__, allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check", help="Validate the existing private file.")
    init = commands.add_parser("init", help="Create .env once. Supply the HTTPS URL privately.",
                               allow_abbrev=False)
    for option in ("build-sha", "domain", "facility-code", "facility-name", "lan-ip", "ram-gib", "webhook-ip"):
        init.add_argument("--" + option, required=True)
    init.add_argument("--onsite-cidr", action="append", required=True, help="Repeat for each approved subnet.")
    init.add_argument("--configuration", choices=PROFILES, default="hospital",
                      help="Starting services for a new facility (default hospital).")
    init.add_argument("--redis", action="store_true", help="Enable the bundled Redis profile explicitly.")
    args = parser.parse_args()
    try:
        if args.command == "init":
            initialize(args)
        load_config(PRIVATE_FILE)
    except ConfigError as exc:
        parser.exit(1, f"{exc}\n")
    except FileExistsError:
        parser.exit(1, "Existing private configuration preserved.\n")
    except (OSError, EOFError, UnicodeError, getpass.GetPassWarning):
        parser.exit(1, "Private configuration unavailable. Check secure input and file permissions.\n")
    print("Hospital Edge private configuration validated.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
