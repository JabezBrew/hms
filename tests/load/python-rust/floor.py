"""Execute a local benchmark command while protecting filesystem headroom."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

GIB = 1024 ** 3


def available():
    disk = os.statvfs(Path.cwd())
    return disk.f_bavail * disk.f_frsize / GIB


def main(argv):
    if len(argv) < 3 or argv[1] != "--":
        raise SystemExit("usage: floor.py MIN_GIB -- COMMAND ...")
    floor = float(argv[0])
    if not 0 < floor < float("inf"):
        raise SystemExit("invalid floor")
    lowest = available()
    if lowest < floor:
        raise SystemExit("storage floor preflight refused")
    environment = dict(os.environ, HMS_TRIAL_MIN_FREE_GIB=str(floor))
    with subprocess.Popen(argv[2:], env=environment, start_new_session=True) as proc:
        try:
            while proc.poll() is None:
                lowest = min(lowest, available())
                if lowest < floor:
                    raise SystemExit("storage floor crossed")
                time.sleep(.5)
            return proc.returncode
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(20)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
            print(f"Storage floor {floor:g} GiB; lowest sample {lowest:.2f} GiB", flush=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
