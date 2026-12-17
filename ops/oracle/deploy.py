"""Deploy one committed HMS revision to the configured Oracle staging host."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import actions
import transport

ROOT = Path(__file__).resolve().parents[2]
SHA = re.compile(r"[a-f0-9]{40}")
FILES = ("source.tar.gz", "images.tar.gz", "manifest.json")


class Refusal(RuntimeError):
    """An operator message containing no subprocess or private configuration data."""


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # Avoid echoing unexpected arguments, especially private SSH options.
        self.print_usage(sys.stderr)
        self.exit(2, "Unsupported Oracle command. Use ./deploy --help.\n")


def git(*args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
               GIT_NO_REPLACE_OBJECTS="1", GIT_OPTIONAL_LOCKS="0")
    return subprocess.check_output(
        ["git", "-C", str(ROOT), "-c", "core.fsmonitor=false", *args],
        stderr=subprocess.DEVNULL, env=env, timeout=60,
    ).strip()


def head():
    sha = git("rev-parse", "--verify", "HEAD^{commit}").decode("ascii")
    if not SHA.fullmatch(sha):
        raise Refusal("Cannot resolve an exact Git commit.")
    return sha


def revision():
    sha = head()
    if git("status", "--porcelain", "--untracked-files=normal") or head() != sha:
        raise Refusal("A clean, stable Git checkout is required. Review uncommitted changes.")
    return sha


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def build(sha, bundle):
    subprocess.run(
        [sys.executable, "-I", "-B", str(ROOT / "ops/free-testing/build-release.py"),
         "--revision", sha, "--output", str(bundle)], cwd=ROOT, check=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if (bundle.is_symlink() or not bundle.is_dir()
            or {p.name for p in bundle.iterdir()} != set(FILES)
            or any(p.is_symlink() or not p.is_file() or p.stat().st_nlink != 1
                   for p in bundle.iterdir())):
        raise Refusal("The local producer did not return a complete, private release.")
    path = bundle / "manifest.json"
    data = json.loads(path.read_bytes())
    if (data["revision"] != sha or data["format"] != "hms-prebuilt-release-v1"
            or data["platform"] != "linux/arm64"):
        raise Refusal("Local manifest identity mismatch.")
    for key, name in zip(("source", "images_archive"), FILES):
        entry = data[key]
        if (entry["file"] != name or entry["size"] != (bundle / name).stat().st_size
                or entry["sha256"] != digest(bundle / name)):
            raise Refusal("Local release archive mismatch.")
    return digest(path)


# Send fixed code on stdin. Positional arguments never become executable text.
# The trusted, installed verifier runs before any code from a candidate tree.
PREFLIGHT = """
import os, platform, shutil, subprocess, sys
from pathlib import Path

sha, tool, private, domain, *args = sys.argv[1:]
tool = Path(tool)
private = Path(private)
bundle = Path('/opt/hms-bundles') / sha
root = Path('/opt/hms-releases') / sha

def check(condition):
    if not condition:
        raise SystemExit(1)

def trusted(path):
    check(path.is_absolute() and path.resolve(strict=True) == path)
    for p in (path, *path.parents):
        s = p.lstat()
        check(s.st_uid in (0, os.geteuid()) and not s.st_mode & 0o022)

check(platform.system() == 'Linux' and platform.machine() in ('arm64', 'aarch64'))
for parent in (bundle.parent, root.parent):
    trusted(parent)
    check(parent.is_dir() and parent.stat().st_uid == os.geteuid())
check(not bundle.parent.stat().st_mode & 0o077)
trusted(private)
trusted(tool)
check(tool.name == 'stage-release.py' and tool.is_file())
for name in ('deploy-lease.py', 'prebuilt_state.py', 'prebuilt_release.py', 'prebuilt_retention.py'):
    control = tool.parents[1] / name
    trusted(control)
    check(control.is_file())
sys.dont_write_bytecode = True
sys.path.insert(0, str(tool.parents[1]))
import prebuilt_release as verifier
values = verifier.read_env(private)
check(values.get('CLIENT_DOMAIN') == domain)
check(verifier.seed_settings(values) == ('false', 'off'))
os.umask(0o077)
env = dict(HOME=str(Path.home()), PATH='/usr/local/bin:/usr/bin:/bin',
           ENV_FILE=str(private), PYTHONDONTWRITEBYTECODE='1',
           HMS_SEED_DEMO_DATA='false', HMS_DEMO_SEED_PROFILE='off')
quiet = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
             env=env, check=True)
"""

PREPARE = PREFLIGHT + """
if os.path.lexists(bundle):
    trusted(bundle)
    check(bundle.is_dir() and not bundle.stat().st_mode & 0o077)
    check(verifier.digest_file(bundle / 'manifest.json') == args[0])
    print('reuse')
else:
    check(not os.path.lexists(root))
    reserve = max(10, int(values.get('HMS_DEPLOY_RESERVE_GIB', '10'))) * 1024**3
    check(shutil.disk_usage(bundle.parent).free >= reserve + int(args[1]))
    bundle.mkdir(mode=0o700)
    print('upload')
"""

_CHECK_BUNDLE = PREFLIGHT + """
trusted(bundle)
check(bundle.is_dir() and not bundle.stat().st_mode & 0o077)
check({p.name for p in bundle.iterdir()} == {'source.tar.gz', 'images.tar.gz', 'manifest.json'})
check(verifier.digest_file(bundle / 'manifest.json') == args[0])
manifest = verifier.manifest(bundle)
check(manifest['revision'] == sha)
"""

STAGE = _CHECK_BUNDLE + """
if not os.path.lexists(root):
    subprocess.run([sys.executable, '-I', '-B', str(tool), '--bundle', str(bundle),
                    '--destination', str(root)], **quiet)
trusted(root)
check(root.is_dir() and root.stat().st_uid == os.geteuid())
print(sha)
"""

APPLY = _CHECK_BUNDLE + """
import tarfile
trusted(root)
check(root.is_dir() and root.stat().st_uid == os.geteuid() and not root.stat().st_mode & 0o077)
verifier.verify_archives(bundle, manifest)
# Refuse extra files (e.g. Python modules or Compose .env overrides) on resume.
check(not os.path.lexists(root / '.git'))
verifier.verify_source(bundle, manifest, root)
with tarfile.open(bundle / 'source.tar.gz', 'r:gz') as source:
    expected = {member.name.rstrip('/') for member in source}
for path in root.rglob('*'):
    check(not path.is_symlink() and str(path.relative_to(root)) in expected)
check(args[1] in ('public', 'access'))
command = ['/bin/sh', 'ops/free-testing/deploy.sh', '--prebuilt-bundle', str(bundle)]
if args[1] == 'public':
    command.append('--public')
subprocess.run(command, cwd=root, **quiet)
"""


def release(cfg, sha):
    ssh = transport.Transport(cfg)
    args = (sha, str(cfg.stage_tool), str(cfg.env_file), cfg.domain)
    print(f"Checking Oracle staging prerequisites for {sha}.", flush=True)
    ssh.python(PREFLIGHT, *args)
    with tempfile.TemporaryDirectory(prefix="hms-oracle-") as temporary:
        bundle = Path(temporary).resolve() / "bundle"
        print("Building and verifying Linux ARM64 images locally.", flush=True)
        fingerprint = build(sha, bundle)
        if revision() != sha:
            raise Refusal("Git revision changed during build. Nothing was transferred.")
        size = sum((bundle / name).stat().st_size for name in FILES)
        print("Checking remote storage and bundle identity.", flush=True)
        result = ssh.python(PREPARE, *args, fingerprint, str(size)).strip()
        if result == "upload":
            print("Transferring private release bundle.", flush=True)
            for name in FILES:
                ssh.upload(bundle / name, f"/opt/hms-bundles/{sha}/{name}")
        elif result != "reuse":
            raise Refusal("Unexpected bundle preparation response.")
        print("Staging release and checking its identity.", flush=True)
        if ssh.python(STAGE, *args, fingerprint).strip() != sha:
            raise Refusal("Staged commit does not match the selected revision.")
        if revision() != sha:
            raise Refusal("Git revision changed before activation. Staged files retained.")
        print("Verifying artifacts, backing up, migrating and starting the release.", flush=True)
        ssh.python(APPLY, *args, fingerprint, "public" if cfg.public else "access")
    print("Verifying the deployed revision and access policy.", flush=True)
    actions.run(cfg, "verify", sha)
    print(f"Verified Oracle staging release {sha}.")
    try:
        actions.run(cfg, "cleanup")
    except (RuntimeError, OSError):
        print("Cleanup plan unavailable. All releases retained. Review ./deploy cleanup separately.",
              file=sys.stderr)


def main(argv=None):
    parser = Parser(prog="./deploy", description=__doc__, allow_abbrev=False)
    parser.add_argument("--dry-run", action="store_true", help="Preview locally without SSH or builds")
    parser.add_argument("--apply", metavar="DIGEST",
                        help="Remove only the image tags in a reviewed cleanup plan")
    parser.add_argument("action", nargs="?", choices=("status", "verify", "backup", "logs", "rollback", "cleanup"))
    parser.add_argument("sha", nargs="?", help="Optional full previous revision for rollback")
    argv = sys.argv[1:] if argv is None else argv
    if "--" in argv:
        parser.error("No argument separator is needed.")
    args = parser.parse_args(argv)
    if args.apply is not None and (list(argv) != ["cleanup", "--apply", args.apply]
                                   or not re.fullmatch(r"[0-9a-f]{64}", args.apply)):
        parser.error("Only cleanup accepts one reviewed plan digest")
    if args.dry_run and args.action:
        parser.error("--dry-run previews the default deployment only")
    if args.sha is not None and (args.action != "rollback" or not SHA.fullmatch(args.sha)):
        parser.error("Only rollback accepts a full lowercase commit SHA")
    try:
        if args.dry_run:
            print(f"Dry run for {head()} (offline, no build or remote changes).")
            try:
                revision()
            except Refusal as error:
                print(f"Deployment blocked. {error}")
            if not (Path.home() / ".config/hms/oracle.json").is_file():
                print("Deployment blocked. Create ~/.config/hms/oracle.json from "
                      "ops/oracle/config.example and set mode 0600.")
            else:
                try:
                    transport.load_config()
                except transport.TransportError as error:
                    print(f"Deployment blocked. {error}")
                else:
                    print("Local Oracle settings and SSH pin format passed validation.")
            print("Check Oracle over SSH, build ARM64, transfer, stage, back up, migrate, "
                  "start and verify. No reseeding or automatic rollback.")
        elif args.action:
            actions.run(transport.load_config(), args.action, args.apply or args.sha)
        else:
            sha = revision()
            release(transport.load_config(), sha)
    except (Refusal, transport.TransportError) as error:
        print(error, file=sys.stderr)
        return 1
    except subprocess.CalledProcessError:
        print("Local Git or ARM64 producer check failed. Verify the checkout, Docker "
              "builder and disk budget. No release was activated.", file=sys.stderr)
        return 1
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        print("Oracle operation failed. Check private configuration, ./deploy status and "
              "rollback anchors before retrying.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Interrupted. Check Oracle status before retrying.", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
