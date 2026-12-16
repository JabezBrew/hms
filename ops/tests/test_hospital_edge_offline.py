"""Native edge transfer. Use real source/archive validation, no daemon, registry or deploy."""
from __future__ import annotations

import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
from types import SimpleNamespace

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "hospital-edge/offline.py"
SPEC = importlib.util.spec_from_file_location("edge_offline_test", SCRIPT)
edge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(edge)
REV = "a" * 40
EPOCH = "202612160078"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def add(archive, name, raw):
    item = tarfile.TarInfo(name)
    item.size = len(raw)
    item.mode = 0o644
    archive.addfile(item, io.BytesIO(raw))


def save_oci(archive, refs, arch, fault=""):
    """Single native platform, shared layer and a different config for each role."""
    def blob(content, media):
        raw = content if isinstance(content, bytes) else json.dumps(content).encode()
        digest = sha(raw)
        add(archive, "blobs/sha256/" + digest, raw)
        return {"digest": "sha256:" + digest, "size": len(raw), "mediaType": "application/vnd.oci." + media}

    def path(blob):
        return "blobs/sha256/" + blob["digest"][7:]

    rows, descriptors = [], []
    layer = blob(b"shared", "image.layer.v1.tar")
    for name, ref in refs.items():
        labels = {"fixture": name}
        if name in ("rust", "frontend"):
            labels.update({"org.opencontainers.image.revision": REV, "systems.thehms.component": name})
        if name == "rust":
            labels["systems.thehms.schema-epoch"] = "0" if fault == "epoch" else EPOCH
        config = blob({"os": "linux", "architecture": arch, "config": {"Labels": labels},
                       "rootfs": {"type": "layers", "diff_ids": [layer["digest"]]}}, "image.config.v1+json")
        descriptor = blob({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
                           "config": config, "layers": [layer]}, "image.manifest.v1+json")
        descriptor["platform"] = {"os": "linux", "architecture": arch}
        descriptor["annotations"] = {"io.containerd.image.name": "docker.io/library/" + ref}
        descriptors.append(descriptor)
        rows.append({"RepoTags": [ref], "Config": path(config), "Layers": [path(layer)]})
    if fault == "extra-tag":
        descriptors[-1]["annotations"]["io.containerd.image.name"] = "foreign:latest"
    add(archive, "index.json", json.dumps({"schemaVersion": 2, "manifests": descriptors}).encode())
    add(archive, "manifest.json", json.dumps(rows).encode())
    add(archive, "oci-layout", b'{"imageLayoutVersion":"1.0.0"}')


@pytest.fixture
def transfer(tmp_path, monkeypatch):
    root = tmp_path.resolve() / "source"
    root.mkdir()
    bundle = root.parent / "bundle"
    files = {name: b"fixture\n" for name in (*edge.CONTROLS, "ops/compose-v2/compose.yml",
            "ops/compose-v2/deploy.sh", "ops/free-testing/deploy.sh", "ops/free-testing/compose.yml",
            "ops/prebuilt_release.py", "backend-rs/Dockerfile", "frontend/Dockerfile")}
    files["ops/compose-v2/runtime-schema-epoch"] = EPOCH.encode()
    files["ops/schema-compatibility.sh"] = f'hms_candidate_breaking_epoch() {{ echo {EPOCH}; }}\n'.encode()
    source = {}
    for name, content in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        path.chmod(0o644)
        source[name] = (0o644, hashlib.sha1(f"blob {len(content)}\0".encode() + content).hexdigest())

    def git(repo, *args, stdout=None):
        if args[0] == "rev-parse":
            return REV.encode()
        assert args == ("archive", "--format=tar", REV)
        with tarfile.open(fileobj=stdout, mode="w", pax_headers={"comment": REV}) as archive:
            for name, content in files.items():
                add(archive, name, content)

    state = SimpleNamespace(root=root, bundle=bundle, commands=[], arch="arm64", redis=False, fault="",
                            free=100 * edge.release.GIB, store="id")
    original = edge.producer.command

    def docker(args, **opts):
        if args[0] != "docker":
            return original(args, **opts)
        state.commands.append(args)
        arch = state.arch
        if args[1] == "--host":
            assert args[2] == "unix:///var/run/docker.sock"
            args = ["docker", *args[3:]]
        cmd = args[1:3]
        if cmd == ["context", "inspect"]:
            data = [{"Name": "local", "Endpoints": {"docker": {"Host": "unix:///var/run/docker.sock"}}}]
        elif cmd == ["info", "--format"]:
            data = {"OSType": "linux", "Architecture": arch, "Driver": "overlay2", "DockerRootDir": str(root)}
        elif cmd == ["buildx", "ls"]:
            data = {"Name": "local", "Driver": "docker", "Nodes": [
                {"Endpoint": "local", "Status": "running", "Platforms": ["linux/" + arch]}]}
        elif cmd == ["buildx", "build"]:
            assert "--load" in args and args[args.index("--platform") + 1] == "linux/" + arch
            assert f"HMS_BUILD_SHA={REV}" in args
            if args[-1].endswith("backend-rs"):
                assert f"HMS_SCHEMA_EPOCH={EPOCH}" in args
            return b""
        elif cmd == ["image", "tag"]:
            assert edge.release.DIGEST.fullmatch(args[3]) and args[4].startswith("hms-edge-")
            return b""
        elif cmd == ["image", "save"]:
            refs = edge.references(REV, state.redis)
            assert args[3:5] == ["--platform", "linux/" + arch] and args[7:] == list(refs.values())
            with tarfile.open(args[6], "w") as archive:
                save_oci(archive, refs, arch, state.fault)
            return b""
        elif cmd == ["image", "load"]:
            assert args[3:5] == ["--platform", "linux/" + arch]
            return b""
        elif cmd == ["image", "inspect"]:
            identity = "sha256:" + "f" * 64
            if state.fault == "export-race" and any("save" in call for call in state.commands):
                identity = "sha256:" + "b" * 64
            if bundle.exists() and state.fault != "retag":
                records = json.loads((bundle / "manifest.json").read_bytes())["images"]
                identity = next(record[state.store] for record in records.values() if record["ref"] == args[3])
            data = [{"Id": identity, "Os": "linux", "Architecture": arch, "Size": 4096}]
        else:
            pytest.fail("Unexpected Docker operation")
        return json.dumps(data).encode()

    for key in ("DOCKER_HOST", "DOCKER_CONTEXT", "BUILDX_BUILDER", "BUILDKIT_HOST"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(edge, "ROOT", root)
    monkeypatch.setattr(edge.platform, "machine", lambda: state.arch)
    monkeypatch.setattr(edge.platform, "system", lambda: "Linux")
    monkeypatch.setattr(edge.producer, "git", git)
    monkeypatch.setattr(edge.producer, "source_tree", lambda repo, rev: source)
    monkeypatch.setattr(edge.producer, "command", docker)
    monkeypatch.setattr(edge.release, "run", docker)
    monkeypatch.setattr(edge.release, "hold_inherited_lease", lambda _: None)
    monkeypatch.setattr(edge.shutil, "disk_usage", lambda _: SimpleNamespace(
        total=128 * edge.release.GIB, used=28 * edge.release.GIB, free=state.free))
    return state


def pack(state):
    edge.pack(state.bundle, state.redis)
    state.commands.clear()
    return sha((state.bundle / "manifest.json").read_bytes())


@pytest.mark.parametrize(("arch", "redis", "store"), [("amd64", True, "config_id"), ("arm64", False, "id")])
def test_load_and_boot_bind_native_images_exact_commit_and_scaling_profile(transfer, arch, redis, store):
    transfer.arch, transfer.redis, transfer.store = arch, redis, store
    digest = pack(transfer)
    edge.load(transfer.bundle, digest)
    assert sum("load" in call for call in transfer.commands) == 1
    transfer.commands.clear()
    pins = edge.verify_installed(transfer.bundle, digest, REV, redis)
    services = {"db", "pgbouncer", "caddy", "frontend", "hms-api", "hms-migrator", "hms-worker"}
    assert set(pins) == (services | ({"redis"} if redis else set()))
    assert pins["hms-api"] == pins["hms-worker"] == pins["hms-migrator"]
    assert len(set(pins.values())) == len(pins) - 2
    assert all("inspect" in call or "info" in call for call in transfer.commands)
    # Oracle remains ARM64 application-only, even when the archive is well-formed.
    value = edge.checked_manifest(transfer.bundle, digest)
    with pytest.raises(edge.VerificationError):
        edge.release.verify_image_archive(transfer.bundle, value)


@pytest.mark.parametrize("fault", ["epoch", "extra-tag", "export-race"])
def test_unverified_exports_are_never_published(transfer, fault):
    transfer.fault = fault
    with pytest.raises(edge.VerificationError):
        pack(transfer)
    assert not transfer.bundle.exists()


@pytest.mark.parametrize("fault", ["wrong-platform", "bad-digest", "corrupt", "changed-source",
                                   "redirect", "full", "public"])
def test_reject_before_docker_load(transfer, fault):
    digest = pack(transfer)
    if fault == "wrong-platform":
        transfer.arch = "amd64"
    elif fault == "bad-digest":
        digest = "0" * 64
    elif fault == "corrupt":
        (transfer.bundle / "images.tar.gz").write_bytes(b"wrong")
    elif fault == "changed-source":
        (transfer.root / "ops/compose-v2/pgbouncer-pools.sh").write_bytes(b"drift")
    elif fault == "redirect":
        path = transfer.bundle / "images.tar.gz"
        path.rename(path.with_suffix(".copy"))
        path.symlink_to(path.with_suffix(".copy"))
    elif fault == "full":
        transfer.free = 1
    elif fault == "public":
        transfer.bundle.chmod(0o755)
    with pytest.raises(edge.VerificationError):
        edge.load(transfer.bundle, digest)
    assert not any("load" in command for command in transfer.commands)


def test_no_start_on_retag_or_profile_or_commit_drift(transfer):
    digest = pack(transfer)
    for revision, redis in ((REV, True), ("b" * 40, False)):
        with pytest.raises(edge.VerificationError):
            edge.verify_installed(transfer.bundle, digest, revision, redis)
    assert not transfer.commands
    transfer.fault = "retag"
    with pytest.raises(edge.VerificationError):
        edge.verify_installed(transfer.bundle, digest, REV, False)


def test_offline_cli_requires_host_lease_before_mutating_docker():
    result = subprocess.run([sys.executable, str(SCRIPT), "load", "--bundle", "/unused", "--sha256", "0" * 64],
                            capture_output=True, check=False, timeout=10)
    assert result.returncode == 1 and b"host deployment lease" in result.stderr
    assert b"/unused" not in result.stderr
