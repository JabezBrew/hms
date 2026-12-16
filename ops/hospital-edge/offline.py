#!/usr/bin/env python3
"""Pack a reviewed native Linux release or load its verified images offline."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ops"))
import prebuilt_release as release
from prebuilt_release import VerificationError, require

_spec = importlib.util.spec_from_file_location("edge_producer", ROOT / "ops/free-testing/build-release.py")
producer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(producer)

FORMAT = "hms-hospital-edge-v1"
INFRA = {"db": "postgres:16-alpine", "pgbouncer": "bitnamilegacy/pgbouncer:1.24.1-debian-12-r10",
         "caddy": "caddy:2-alpine", "redis": "redis:7-alpine"}
CONTROLS = ("ops/hospital-edge/compose.yml", "ops/hospital-edge/Caddyfile",
            "ops/hospital-edge/edge_config.py", "ops/hospital-edge/offline.py",
            "ops/hospital-edge/start.py", "ops/hospital-edge/export-ca.py",
            "ops/hospital-edge/backup.py", "ops/backup_retention.py", "ops/deploy-lease.py",
            "ops/schema-compatibility.sh", "ops/free-testing/build-release.py",
            "ops/compose-v2/database_pools.py", "ops/compose-v2/pgbouncer-pools.sh")
MACHINES = {"arm64": "arm64", "aarch64": "arm64", "amd64": "amd64", "x86_64": "amd64"}
DOCKER = ["docker", "--host", "unix:///var/run/docker.sock"]


def native_architecture():
    machine = platform.machine().lower()
    require(machine in MACHINES, "Hospital Edge requires ARM64 or x86-64.")
    return MACHINES[machine]


def references(revision, redis):
    names = ("rust", "frontend", *release.INFRA) + (("redis",) if redis else ())
    return {name: f"hms-edge-{name}:{revision}" for name in names}


def image_records(archive, refs, sizes):
    """Identify a single-platform save before independent OCI and layer checks.

    A classic Docker store identifies images by config digest. A containerd
    store can use the platform manifest digest, distinct from the upstream
    multi-platform index. Bind both to the actual exported archive.
    """
    with tarfile.open(archive, "r:") as saved:
        def read(name):
            member = saved.getmember(name)
            require(member.isfile() and 0 < member.size <= release.MAX_JSON,
                    "Invalid Docker export metadata.")
            return saved.extractfile(member).read()

        manifests = {}
        if "index.json" in saved.getnames():
            for item in release.strict_json(read("index.json"))["manifests"]:
                digest = item["digest"]
                require(release.DIGEST.fullmatch(digest), "Invalid exported OCI identity.")
                content = release.strict_json(read("blobs/sha256/" + digest[7:]))
                require("config" in content, "Use a Docker engine that exports one native manifest "
                        "per image with image save --platform. Nested indexes are unsupported.")
                manifests[content["config"]["digest"]] = digest
        records = {}
        by_ref = {ref: name for name, ref in refs.items()}
        for item in release.strict_json(read("manifest.json")):
            ref, = item["RepoTags"]
            name = by_ref[ref]
            config = "sha256:" + hashlib.sha256(read(item["Config"])).hexdigest()
            records[name] = {"ref": ref, "id": manifests.get(config, config),
                             "config_id": config, "size": sizes[name]}
        return records


def local_image(ref, arch):
    image, = release.docker_json(["image", "inspect", ref])
    require(image["Os"] == "linux" and image["Architecture"] == arch and release.DIGEST.fullmatch(image["Id"]),
            "Missing or incompatible native infrastructure or application image.")
    release.positive(image.get("Size"), "Unknown Docker image size.")
    return image["Id"], image["Size"]


def save_images(work, bundle, source, value):
    revision, arch = value["revision"], value["architecture"]
    refs = references(revision, value["redis"])
    builder = producer.verify_local_engine(architecture=arch)
    identities = {name: local_image(INFRA[name], arch) for name in refs if name in INFRA}
    for name, ref in refs.items():
        if name in INFRA:
            # Use the inspected object. Never replace upstream tags on the receiving host.
            producer.command(["docker", "image", "tag", identities[name][0], ref])
        else:
            producer.ensure_space(work, 24, 16)
            require(producer.verify_local_engine(architecture=arch) == builder, "Builder context changed.")
            command = ["docker", "buildx", "build", "--builder", builder, "--load",
                       "--platform", "linux/" + arch, "--provenance=false", "--sbom=false",
                       "--tag", ref, "--build-arg", "HMS_BUILD_SHA=" + revision]
            if name == "rust":
                command += ["--build-arg", "CARGO_BUILD_JOBS=1", "--build-arg",
                            "HMS_SCHEMA_EPOCH=" + value["schema_epoch"]]
            directory = source / ("backend-rs" if name == "rust" else "frontend")
            producer.command([*command, str(directory)], stdout=subprocess.DEVNULL, timeout=7200)
            identities[name] = local_image(ref, arch)

    sizes = {name: size for name, (_, size) in identities.items()}
    require(shutil.disk_usage(work).free > 2 * sum(sizes.values()) + 16 * release.GIB,
            "Insufficient disk space for image export.")
    archive = work / "images.tar"
    producer.command(["docker", "image", "save", "--platform", "linux/" + arch,
                      "--output", str(archive), *refs.values()], timeout=1800)
    require(all(local_image(ref, arch) == identities[name] for name, ref in refs.items()),
            "An image changed during export. Review the builder before retrying.")
    value["images"] = image_records(archive, refs, sizes)
    producer.compress_file(archive, bundle / "images.tar.gz")
    expanded = release.verify_edge_archive(bundle, value, measuring=True,
                                           architecture=arch, redis=value["redis"])
    for name, size in expanded.items():
        value["images"][name]["unpacked_size"] = size


def pack(output, redis):
    output = output.absolute()
    require(not os.path.lexists(output) and output.parent.resolve(strict=True) == output.parent
            and not output.is_relative_to(ROOT),
            "Use a new output directory under a real parent outside the checkout.")
    revision = producer.git(ROOT, "rev-parse", "--verify", "HEAD").decode().strip()
    expected = producer.source_tree(ROOT, revision)
    producer.ensure_space(output.parent, 24, 16)
    with tempfile.TemporaryDirectory(prefix=".edge-", dir=output.parent) as temporary:
        work = Path(temporary)
        source, bundle = work / "source", work / "bundle"
        source.mkdir()
        bundle.mkdir()
        archive = work / "source.tar"
        with archive.open("xb") as stream:
            producer.git(ROOT, "archive", "--format=tar", revision, stdout=stream)
        producer.extract_source(archive, source, revision, expected)
        producer.compress_file(archive, bundle / "source.tar.gz")
        value = {"format": FORMAT, "revision": revision, "schema_epoch": producer.source_epoch(source),
                 "architecture": native_architecture(), "redis": redis,
                 "source": producer.file_record(bundle / "source.tar.gz")}
        release.verify_source(bundle, value, source, extra_controls=CONTROLS)
        save_images(work, bundle, source, value)
        value["images_archive"] = producer.file_record(bundle / "images.tar.gz")
        manifest = bundle / "manifest.json"
        manifest.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")
        digest = release.digest_file(manifest)
        for path in bundle.iterdir():
            with path.open("rb") as stream:
                os.fsync(stream.fileno())
        producer.publish(bundle, output)
    print(f"edge_revision={revision}\nedge_manifest_sha256={digest}\nedge_source_sha256={value['source']['sha256']}")


def checked_manifest(bundle, sha256):
    require(bundle.is_absolute() and bundle.resolve(strict=True) == bundle and bundle.is_dir(),
            "Use a real absolute bundle directory.")
    owner = bundle.stat()
    require(owner.st_uid == os.geteuid() and not owner.st_mode & 0o077,
            "Use an operator-owned private bundle directory.")
    path = bundle / "manifest.json"
    require(release.regular(path, private=True).st_size <= release.MAX_JSON, "Oversized release manifest.")
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == sha256, "Approved manifest SHA-256 mismatch.")
    value = release.strict_json(raw)
    release.keys(value, ("format", "revision", "schema_epoch", "architecture", "redis",
                         "source", "images_archive", "images"), "Invalid Hospital Edge manifest.")
    require(value["format"] == FORMAT and release.REVISION.fullmatch(value["revision"])
            and release.EPOCH.fullmatch(value["schema_epoch"]) and type(value["redis"]) is bool
            and value["architecture"] == native_architecture(), "Wrong native platform or release identity.")
    for key, filename in (("source", "source.tar.gz"), ("images_archive", "images.tar.gz")):
        item = value[key]
        release.keys(item, ("file", "size", "sha256"), "Invalid transfer record.")
        require(item["file"] == filename and release.SHA256.fullmatch(item["sha256"]),
                "Invalid archive name or digest.")
        release.positive(item["size"], "Invalid transfer size.")
    refs = references(value["revision"], value["redis"])
    release.keys(value["images"], refs, "Incomplete or unexpected Hospital Edge image set.")
    for name, ref in refs.items():
        image = value["images"][name]
        release.keys(image, ("ref", "id", "config_id", "size", "unpacked_size"), "Invalid image record.")
        require(image["ref"] == ref and release.DIGEST.fullmatch(image["id"])
                and release.DIGEST.fullmatch(image["config_id"]), "Invalid image identity.")
        for key in ("size", "unpacked_size"):
            release.positive(image[key], "Invalid image size.", release.MAX_EXPANDED_IMAGE)
    return value


def check_node(value):
    require(platform.system() == "Linux", "Load and start require a local Linux node.")
    info = release.strict_json(release.run([*DOCKER, "info", "--format", "{{json .}}"]))
    require(info.get("OSType") == "linux" and MACHINES.get(info.get("Architecture")) == value["architecture"],
            "Docker engine does not match the native bundle platform.")
    return info


def inspect_installed(value):
    pins = {}
    for name, expected in value["images"].items():
        actual, = release.strict_json(release.run([*DOCKER, "image", "inspect", expected["ref"]]))
        require(actual["Os"] == "linux" and actual["Architecture"] == value["architecture"]
                and actual["Id"] in (expected["id"], expected["config_id"]),
                "Installed image identity or platform differs from the approved release.")
        pins[name] = actual["Id"]
    rust = pins.pop("rust")
    return {**pins, **{service: rust for service in release.RUST_SERVICES}}


def verify_installed(bundle: Path, sha256: str, revision: str, redis: bool) -> dict[str, str]:
    """Recheck source and immutable local image pins at start. No load or pull."""
    try:
        value = checked_manifest(bundle, sha256)
        require(value["revision"] == revision and value["redis"] == redis,
                "Select a release matching HMS_BUILD_SHA and the Redis profile.")
        require(release.digest_file(bundle / "source.tar.gz") == value["source"]["sha256"],
                "Invalid release source checksum.")
        release.verify_source(bundle, value, ROOT, extra_controls=CONTROLS)
        check_node(value)
        return inspect_installed(value)
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        raise VerificationError("Offline release or local image verification failed.") from None


def load(bundle, sha256):
    release.hold_inherited_lease(ROOT)
    value = checked_manifest(bundle, sha256)
    release.verify_archives(bundle, value)
    release.verify_source(bundle, value, ROOT, extra_controls=CONTROLS)
    release.verify_edge_archive(bundle, value, measuring=False, architecture=value["architecture"],
                                redis=value["redis"])
    info = check_node(value)
    root = release.storage_directory(info.get("DockerRootDir"), "Unknown Docker storage root.")
    storage = release.image_storage(root, info, {})
    needed = sum(max(item["size"], 2 * item["unpacked_size"]) + release.GIB
                 for item in value["images"].values())
    # Image layers and Docker's temporary import spool may occupy different disks.
    charges = {storage.stat().st_dev: (storage, needed)}
    device = root.stat().st_dev
    charges[device] = (root, charges.get(device, (root, 0))[1] + value["images_archive"]["size"])
    for destination, required in charges.values():
        disk = shutil.disk_usage(destination)
        remaining = disk.free - required
        require(remaining > 10 * release.GIB and (disk.total - remaining) * 100 < disk.total * 85,
                "Insufficient image storage headroom. Preserve database and recovery space.")
    release.run([*DOCKER, "image", "load", "--platform", "linux/" + value["architecture"],
                 "--input", str(bundle / "images.tar.gz")], timeout=1800)
    inspect_installed(value)
    print("Verified Hospital Edge images are installed. No services were started.")


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "Invalid release arguments. See --help.\n")


def main():
    parser = Arguments(description=__doc__, allow_abbrev=False)
    commands = parser.add_subparsers(dest="action", required=True)
    make = commands.add_parser("pack", help="Build the clean HEAD commit on a matching native builder.")
    make.add_argument("--output", type=Path, required=True)
    make.add_argument("--redis", action="store_true", help="Include the optional redis-scale image.")
    install = commands.add_parser("load", help="Load an approved release under ops/deploy-lease.py.")
    install.add_argument("--bundle", type=Path, required=True)
    install.add_argument("--sha256", required=True, help="Independently approved manifest SHA-256.")
    args = parser.parse_args()
    try:
        if args.action == "pack":
            pack(args.output, args.redis)
        else:
            load(args.bundle, args.sha256)
    except (producer.ReleaseError, VerificationError) as error:
        parser.exit(1, f"Hospital Edge release failed. {error}\n")
    except (OSError, KeyError, ValueError, TypeError, AttributeError, tarfile.TarError):
        parser.exit(1, "Hospital Edge release failed. Check source, bundle and local Docker.\n")


if __name__ == "__main__":
    main()
