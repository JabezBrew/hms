"""Run the opt-in HMS lab-order comparison. Output contains aggregate measurements only."""
import argparse
import concurrent.futures
import contextlib
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import threading
import time
import urllib.parse

import fixture


ROUTE = "/api/v2/laboratory/orders"
ARMS = ("rust-direct", "rust-worker", "go-worker")


def check(condition, diagnostic):
    if not condition:
        raise RuntimeError(diagnostic)


def command(args, env=None):
    run = subprocess.run(args, env=env, capture_output=True, text=True, timeout=120)
    check(run.returncode == 0, f"{Path(args[0]).name} {args[1]} failed (exit {run.returncode})")
    return run.stdout.strip()


@contextlib.contextmanager
def private_postgres(directory):
    """A fresh volume and loopback port. Never touches the user's existing HMS database."""
    engine = os.environ.get("DOCKER_HOST") or command(
        ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"])
    check(engine.startswith("unix:///"), "local Docker socket required")
    client = ["docker", "--host", engine]
    name = "hms-lab-go-" + secrets.token_hex(6)
    compose = directory / "compose.yml"
    compose.write_text("""services:
  db:
    image: postgres:15-alpine
    pull_policy: never
    environment:
      POSTGRES_PASSWORD: ${TRIAL_PG_PASSWORD:?}
    ports:
      - "127.0.0.1::5432"
    volumes:
      - data:/var/lib/postgresql/data
volumes:
  data: {}
""")
    pg_secret = secrets.token_urlsafe(32)
    env = {k: v for k, v in os.environ.items() if k not in ("DOCKER_HOST", "DOCKER_CONTEXT")}
    env["TRIAL_PG_PASSWORD"] = pg_secret
    docker = client + ["compose", "--project-name", name, "--file", str(compose)]
    try:
        command(docker + ["up", "--detach", "--no-build"], env)
        binding = command(docker + ["port", "db", "5432"], env)
        host, port = binding.rsplit(":", 1)
        check(host == "127.0.0.1" and port.isdigit(), "unexpected database binding")
        pg = dict(PGHOST=host, PGPORT=port, PGUSER="postgres", PGPASSWORD=pg_secret)
        deadline = time.monotonic() + 50
        while time.monotonic() < deadline:
            ping = subprocess.run(["psql", "-XAtw", "-d", "postgres", "-c", "SELECT 1"],
                                  env=dict(os.environ, **pg), capture_output=True, timeout=5)
            if ping.returncode == 0 and ping.stdout.strip() == b"1":
                break
            time.sleep(.25)
        else:
            raise RuntimeError("disposable Postgres did not become ready")
        yield pg
    finally:
        command(docker + ["down", "--volumes", "--timeout", "5"], env)
        for resource in ("container", "volume", "network"):
            selection = "-aq" if resource == "container" else "-q"
            remaining = command(client + [resource, "ls", selection, "--filter",
                                          "label=com.docker.compose.project=" + name], env)
            check(not remaining, "trial Compose resource cleanup incomplete")


@contextlib.contextmanager
def temporary_env(values):
    original = {key: os.environ.get(key) for key in values}
    os.environ.update(values)
    try:
        yield
    finally:
        for key, value in original.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


@contextlib.contextmanager
def child(argv, env):
    with subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL) as process:
        try:
            yield process
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(5)


def unused_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def get(connection, path, token=None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    connection.request("GET", path, headers=headers)
    response = connection.getresponse()
    return response.status, response.read()


def await_ready(process, probe):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        check(process.poll() is None, "trial service exited before readiness")
        try:
            if probe():
                return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(.08)
    raise RuntimeError("trial service readiness timed out")


def ready(port):
    with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=2)) as conn:
        status, body = get(conn, "/api/v2/health/ready")
        return status == 200 and json.loads(body)["data"]["status"] == "ready"


@contextlib.contextmanager
def arm(name, directory, binaries, db, pool):
    port = unused_port()
    private = directory / "worker"
    private.mkdir(mode=0o700)
    sock = private / "w.sock"
    env = dict(db.runtime_env, HMS_API_LISTEN_ADDR=f"127.0.0.1:{port}", HMS_DATABASE_MAX_CONNECTIONS=str(pool),
               HMS_LAB_TRIAL_SOCKET=str(sock))
    worker_env = dict(PATH=os.environ["PATH"], HMS_LAB_TRIAL_SOCKET=str(sock),
                      HMS_TRIAL_DSN=db.reader_dsn, HMS_TRIAL_SQL_DIR=str(directory.parent / "sql"),
                      HMS_LAB_TRIAL_POOL_SIZE=str(pool), GOMAXPROCS="2")
    with contextlib.ExitStack() as stack:
        processes = {}
        if name != "rust-direct":
            args = [binaries.rust, "worker"] if name == "rust-worker" else [binaries.go]
            worker = stack.enter_context(child(args, worker_env))
            await_ready(worker, sock.is_socket)
            processes["worker"] = worker.pid
        gateway = stack.enter_context(child(
            [binaries.rust, "rust" if name == "rust-direct" else "gateway"], env))
        await_ready(gateway, lambda: ready(port))
        processes["http"] = gateway.pid
        yield port, processes


def canonical(body):
    return json.dumps(json.loads(body), sort_keys=True, separators=(",", ":")).encode()


def parity(port, tokens, db, limit):
    expected_ids = set(db.allowed_order_ids)
    first = f"{ROUTE}?limit={limit}"
    path = first
    seen = set()
    digest = hashlib.sha256()
    samples = []
    with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=10)) as conn:
        for token, route, expected in [(None, first, 401), (tokens["denied"], first, 403),
                                       (tokens["allowed"], first + "&cursor=invalid", 400)]:
            code, raw = get(conn, route, token)
            check(code == expected, f"access or input control returned {code}, expected {expected}")
            # The HMS error envelope may include a per-request ID.
            fields = json.loads(raw)
            digest.update(str((code, fields.get("error", {}).get("code"))).encode())
        while True:
            code, raw = get(conn, path, tokens["allowed"])
            check(code == 200, f"authorized page returned {code}")
            stable = canonical(raw)
            digest.update(stable)
            if len(samples) < 2:
                samples.append((path, hashlib.sha256(stable).digest()))
            body = json.loads(raw)
            page = body["page"]
            ids = [row["id"] for row in body["data"]]
            for row in body["data"]:
                if row["id"] == db.own_entry_order_id:
                    check(row["order_verification_eligibility"] == "own_entry", "viewer scope mismatch")
            check(len(ids) <= limit and page["limit"] == limit and
                  len(set(ids)) == len(ids) and not seen.intersection(ids), "invalid page membership")
            seen.update(ids)
            if not page["has_next"]:
                check(page["next_cursor"] is None, "terminal cursor mismatch")
                break
            check(len(ids) == limit and len(seen) <= len(expected_ids), "invalid page boundary")
            path = first + "&cursor=" + urllib.parse.quote(page["next_cursor"], safe="")
        check(seen == expected_ids and len(samples) == 2, "fixture ownership or paging mismatch")
    return digest.hexdigest(), samples


def process_measurements(pids):
    result = command(["ps", "-o", "pid=,rss=,time=", "-p", ",".join(map(str, pids.values()))])
    data = {}
    for row in result.splitlines():
        pid, rss, times = row.split()
        seconds = 0.
        for piece in times.split(":"):
            seconds = seconds * 60 + float(piece)
        data[int(pid)] = (int(rss) / 1024, seconds)
    return {role: data[pid] for role, pid in pids.items()}


def percentile(values, p):
    return sorted(values)[math.ceil(len(values) * p / 100) - 1]


def source_digest(root, patterns):
    digest = hashlib.sha256()
    paths = {p for pattern in patterns for p in root.glob(pattern) if p.is_file()}
    for path in sorted(paths):
        digest.update(path.relative_to(root).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def measure(port, pids, token, samples, count, clients, rate):
    # Each client keeps one HTTP/1.1 connection. A fixed arrival schedule exposes
    # missed slots in the latency measured from the scheduled request time.
    connections = [http.client.HTTPConnection("127.0.0.1", port, timeout=10)
                   for _ in range(clients)]
    try:
        for i in range(clients * 8):
            status, body = get(connections[i % clients], samples[i % 2][0], token)
            check(status == 200, "warmup request failed")
        before = process_measurements(pids)
        readings = []
        stop = threading.Event()
        def sample_memory():
            while not stop.is_set():
                readings.append(process_measurements(pids))
                stop.wait(.15)
        def lane(index):
            results = []
            for i in range(index, count, clients):
                due = start + i / rate
                time.sleep(max(0, due - time.perf_counter()))
                path, expected = samples[i % len(samples)]
                dispatched = time.perf_counter()
                status, body = get(connections[index], path, token)
                end = time.perf_counter()
                check(status == 200 and hashlib.sha256(canonical(body)).digest() == expected,
                      "response parity failed during timing")
                results.append(((end - dispatched) * 1000, (end - due) * 1000))
            return results
        with concurrent.futures.ThreadPoolExecutor(max_workers=clients + 1) as executor:
            monitor = executor.submit(sample_memory)
            try:
                start = time.perf_counter() + .12
                tasks = [executor.submit(lane, n) for n in range(clients)]
                observations = [item for task in tasks for item in task.result()]
                elapsed = time.perf_counter() - start
            finally:
                stop.set()
                monitor.result()
        after = process_measurements(pids)
        readings.extend((before, after))
        service, scheduled = zip(*observations)
        return dict(requests=count, observed_rps=round(count/elapsed, 1),
                    latency_ms={f"p{p}": round(percentile(service, p), 3) for p in (50,95,99)},
                    scheduled_p99_ms=round(percentile(scheduled, 99), 3),
                    cpu_ms_per_request={r: round((after[r][1] - before[r][1])*1000/count, 4) for r in pids},
                    sampled_peak_rss_mib={r: round(max(row[r][0] for row in readings), 2) for r in pids},
                    summed_peak_rss_mib=round(max(sum(v[0] for v in row.values()) for row in readings), 2))
    finally:
        for conn in connections:
            conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("rust", "go", "migrator"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--requests", type=int, default=400)
    parser.add_argument("--rate", type=int, default=60)
    parser.add_argument("--second-rate", type=int)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    check(not args.output.exists(), "choose a new result file")
    rates = [args.rate] + ([args.second_rate] if args.second_rate is not None else [])
    check(1 <= args.rounds <= 9 and 10 <= args.requests <= 20000 and
          all(1 <= rate <= 500 for rate in rates) and len(set(rates)) == len(rates),
          "trial size outside supported bounds")
    for key in ("rust","go","migrator"):
        setattr(args, key, getattr(args,key).resolve(strict=True))
    records = []
    reference = None
    with tempfile.TemporaryDirectory(prefix="hlg-", dir="/private/tmp" if Path("/private/tmp").exists() else None) as tmp:
        root = Path(tmp)
        with private_postgres(root) as creds, temporary_env(creds), fixture.dataset(args.migrator) as db:
            sql = root / "sql"
            sql.mkdir(mode=0o700)
            command([str(args.rust), "export-sql", str(sql)],
                    dict(PATH=os.environ["PATH"], HMS_TRIAL_DSN=db.reader_dsn))
            sql_hashes = {path.stem: hashlib.sha256(path.read_bytes()).hexdigest()
                          for path in sorted(sql.glob("*.sql"))}
            pg_version = db.sql("SHOW server_version")
            for round_index in range(args.rounds):
                for n in range(len(ARMS)):
                    name = ARMS[(round_index + n) % len(ARMS)]
                    stage = root / f"r{round_index}-{name}"
                    stage.mkdir(mode=0o700)
                    with arm(name, stage, args, db, 4) as (port, pids):
                        tokens = db.login(f"http://127.0.0.1:{port}")
                        signature, samples = parity(port, tokens, db, 20)
                        if reference is None:
                            reference = signature
                        check(reference == signature, "Rust/Go contract mismatch")
                        for rate in rates[::1 if round_index % 2 == 0 else -1]:
                            row = measure(port, pids, tokens["allowed"], samples, args.requests, 4, rate)
                            records.append(dict(arm=name, round=round_index + 1, target_rps=rate, **row))
                            print(f"Round {round_index+1}, {name}, {rate} rps: {row['requests']} matched requests", flush=True)
            orders = db.order_count
    here = Path(__file__).resolve().parent
    report = dict(orders=orders, page_size=20, clients=4, pool_size=4, offered_rates=rates,
                  postgres_version=pg_version, rust_source_sha256=source_digest(here.parents[2]/"backend-rs",
                      ("Cargo.toml","Cargo.lock","crates/*/Cargo.toml","crates/*/src/**/*.rs",
                       "crates/*/examples/**/*.rs","migrations/*.sql")),
                  go_source_sha256=source_digest(here, ("*.go","go.mod","go.sum")),
                  full_page_parity=True, cleanup_complete=True, sql_sha256=sql_hashes,
                  binary_sha256={k: hashlib.sha256(getattr(args,k).read_bytes()).hexdigest()
                                 for k in ("rust","go","migrator")}, runs=records)
    with args.output.open("x") as output:
        json.dump(report, output, indent=2)
        output.write("\n")


if __name__ == "__main__":
    main()
