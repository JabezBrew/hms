#!/usr/bin/env python3
"""Run guarded Cargo tests with a fresh, seeded PostgreSQL template for Hospital fixtures."""
import argparse
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import uuid


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-dir", required=True)
    parser.add_argument("--timeout-seconds", type=int, default=3600)
    parser.add_argument("--min-free-gib", type=float, help="explicit storage floor for the Cargo guard")
    parser.add_argument("--log-file", help="new private Cargo test log (see ops/CARGO_BUDGET.md)")
    parser.add_argument("--setup-log-file", help="new private Cargo log for template preparation")
    parser.add_argument("cargo_args", nargs=argparse.REMAINDER, help="-- followed by cargo test arguments")
    args = parser.parse_args()
    test_args = args.cargo_args
    if test_args and test_args[0] != "--":
        parser.error("place cargo test arguments after --")
    if "HMS_TEST_DATABASE_URL" in os.environ:
        parser.error("this runner requires isolated local databases; unset HMS_TEST_DATABASE_URL")

    run_id = uuid.uuid4().hex
    template = "hms_v2_test_tpl_" + run_id
    env = os.environ.copy()
    for variable in ("PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR", "PGOPTIONS"):
        env.pop(variable, None)
    env.update(HMS_TEST_HOSPITAL_TEMPLATE=run_id,
               PGPASSWORD=env.get("HMS_TEST_DATABASE_PASSWORD") or env.get("PGPASSWORD") or "postgres")
    cpu_count = getattr(os, "process_cpu_count", os.cpu_count)() or 1
    env.setdefault("RUST_TEST_THREADS", str(min(8, cpu_count)))
    server = ["-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-w"]
    guard = [sys.executable, str(ROOT / "scripts/cargo-budget.py"), "--target-dir", args.target_dir,
             "--timeout-seconds", str(args.timeout_seconds)]
    if args.min_free_gib is not None:
        guard += ["--min-free-gib", str(args.min_free_gib)]
    child = None
    stopped = 0

    def stop(signum, _frame):
        nonlocal stopped
        stopped = signum
        if child is not None:
            child.send_signal(signum)

    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, stop)

    def guarded(arguments):
        nonlocal child
        if stopped:
            return 128 + stopped
        with subprocess.Popen(guard + arguments, cwd=ROOT, env=env, start_new_session=True) as process:
            child = process
            try:
                if stopped:
                    process.send_signal(stopped)
                status = process.wait()
            finally:
                child = None
        return 128 + stopped if stopped else status

    def pg(command, capture=False):
        result = subprocess.run(command, env=env, start_new_session=True, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, text=True)
        if result.returncode:
            raise RuntimeError(f"{command[0]} failed on the local test server (status {result.returncode})")
        return result.stdout

    psql = ["psql", *server, "-XAt", "-v", "ON_ERROR_STOP=1", "-d", "postgres", "-c"]
    pg(["createdb", *server, "--maintenance-db=postgres", template])
    try:
        print("Preparing the Hospital template", flush=True)
        setup_log = ["--log-file", args.setup_log_file] if args.setup_log_file else []
        status = guarded(setup_log + ["--", "run", "-p", "hms-db", "--example", "seed_hospital_template"])
        if status:
            return status
        # Only our generated identifier reaches SQL. Freeze before publishing to the test processes.
        pg(psql + [f'ALTER DATABASE "{template}" ALLOW_CONNECTIONS false'])
        log = ["--log-file", args.log_file] if args.log_file else []
        return guarded(log + ["--", "test", *(test_args[1:] or ["--workspace"])])
    finally:
        # A terminated test binary cannot run Rust Drop. Reap only this run's
        # generated, postgres-owned children after the guard closes its process group.
        children = f"hms_v2_test_{run_id}_[0-9a-f]{{16}}"
        try:
            names = pg(psql + [f"SELECT datname FROM pg_catalog.pg_database WHERE datname ~ '^{children}$'"
                               " AND datdba = current_user::regrole"], capture=True).splitlines()
            for name in names:
                if not re.fullmatch(children, name):
                    raise RuntimeError("unexpected test database cleanup result")
                pg(["dropdb", *server, "--maintenance-db=postgres", "--if-exists", "--force", name])
        finally:
            pg(["dropdb", *server, "--maintenance-db=postgres", template])


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError) as error:
        print(f"test-rust: {error}", file=sys.stderr)
        sys.exit(1)
