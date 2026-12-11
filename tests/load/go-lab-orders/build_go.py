"""Measure Go build storage with private caches; retain only the requested executable and report."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


def allocated(path):
    # Go renames and removes temporary objects while the sampler is walking.
    r = subprocess.run(["du", "-sk", str(path)], capture_output=True, text=True)
    return int(r.stdout.split()[0]) / 1024 if r.stdout.strip() else 0


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--binary", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    opts = cli.parse_args()
    if opts.binary.exists() or opts.output.exists():
        cli.error("use new output paths")
    source = Path(__file__).resolve().parent
    default_proxy = os.environ.get("GOPROXY") or subprocess.check_output(["go", "env", "GOPROXY"], text=True).strip()
    measurements = {}
    with tempfile.TemporaryDirectory(prefix="hms-lab-go-build-") as temporary:
        root = Path(temporary)
        for name in ("src", "cache", "mods", "work", "path"):
            (root/name).mkdir()
        for path in (*source.glob("*.go"), source/"go.mod", source/"go.sum"):
            shutil.copyfile(path, root/"src"/path.name)
        env = dict(os.environ, GOCACHE=str(root/"cache"), GOMODCACHE=str(root/"mods"),
                   GOTMPDIR=str(root/"work"), GOPATH=str(root/"path"), GOPROXY=default_proxy,
                   GOENV="off", GOWORK="off", GOFLAGS="", GOTOOLCHAIN="local", CGO_ENABLED="0",
                   GOTELEMETRY="off")
        compiled = root/"lab-worker"
        build = ["build", "-p", "1", "-mod=readonly", "-trimpath", "-o", str(compiled), "."]
        for name, args in (("cold_build", build), ("edit_build", build),
                           ("unit_tests", ["test", "-p", "1", "-mod=readonly", "-trimpath", "./..."])):
            if name == "edit_build":
                # Change an error literal in the private copy, forcing compile and relink.
                path = root/"src"/"main.go"
                body = path.read_text()
                needle = '"missing exported SQL"'
                if needle not in body:
                    raise RuntimeError("edit workload no longer matches the source")
                path.write_text(body.replace(needle, '"missing benchmark SQL"'))
            elif name == "unit_tests":
                shutil.copyfile(source/"main.go", root/"src"/"main.go")
            start = time.perf_counter()
            high = 0
            with subprocess.Popen(["go", *args], cwd=root/"src", env=env, stdout=subprocess.DEVNULL) as proc:
                while proc.poll() is None:
                    high = max(high, allocated(root))
                    try:
                        proc.wait(.12)
                    except subprocess.TimeoutExpired:
                        pass
                if proc.returncode:
                    raise RuntimeError(f"{name} failed with exit {proc.returncode}")
            elapsed = time.perf_counter() - start
            measurements[name] = dict(seconds=round(elapsed, 2), cache_mib=round(allocated(root/"cache"), 2),
                                      modules_mib=round(allocated(root/"mods"), 2),
                                      sampled_peak_total_mib=round(max(high, allocated(root)), 2))
            if name == "cold_build":
                shutil.copy2(compiled, opts.binary)
    measurements["binary_mib"] = round(opts.binary.stat().st_size / 2**20, 2)
    measurements["go_version"] = subprocess.check_output(["go","version"], text=True).strip()
    with opts.output.open("x") as out:
        json.dump(measurements, out, indent=2)
        out.write("\n")


if __name__ == "__main__":
    main()
