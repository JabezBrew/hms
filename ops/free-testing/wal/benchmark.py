"""Run a matched WAL comparison on one fresh, networkless local PostgreSQL 16."""
import argparse
import json
import math
import os
from pathlib import Path
import random
import re
import signal
from statistics import median
import subprocess
import sys
import tempfile
import time

DOCKER = ['docker']
IMAGE = 'postgres:16-alpine'
CODECS = ['off', 'pglz', 'lz4', 'zstd']
FLAGS = """shared_buffers=512MB max_connections=60 effective_cache_size=2GB work_mem=8MB
maintenance_work_mem=128MB checkpoint_completion_target=0.9 checkpoint_timeout=15min
max_wal_size=1GB min_wal_size=128MB wal_compression=zstd random_page_cost=1.1
effective_io_concurrency=200 shared_preload_libraries=pg_stat_statements
pg_stat_statements.max=10000 pg_stat_statements.track=top track_io_timing=on
log_statement=none log_min_duration_statement=-1 log_min_error_statement=panic
log_parameter_max_length=0 log_parameter_max_length_on_error=0 listen_addresses=""".split()


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def docker(*args, stdin='', timeout=60):
    proc = subprocess.run([*DOCKER, *args], text=True, capture_output=True,
                          input=stdin, timeout=timeout)
    step = args[0]
    if step == 'exec':
        step += ' ' + next((s for s in args if s in ('psql', 'pgbench', 'awk', 'cat', 'sh', 'initdb', 'pg_ctl', 'pg_checksums')), 'other')
    require(proc.returncode == 0, 'Docker step failed: ' + step)
    return proc.stdout.strip()


def orders(seed, rounds):
    rng = random.Random(seed)
    for _ in range(rounds // 4):
        names = rng.sample(CODECS, len(CODECS))
        # Each algorithm occupies each slot once, and follows each other once.
        for i in rng.sample(range(4), 4):
            yield [names[(i + j) % 4] for j in [0, 1, 3, 2]]


def report(tx_times, rates, wal, fpi, cpu):
    times = sorted(tx_times)
    pct = {f'p{p}_ms': times[math.ceil(p * len(times) / 100) - 1] / 1000
           for p in (50, 95, 99)}
    return dict(tx=len(times), errors=0, median_tps=round(median(rates), 2),
                wal_bytes=wal, full_page_images=fpi, cpu_us_per_tx=round(cpu / len(times), 1), **pct)


def measure(cid, codec, suite, seed, slot):
    def execute(*args, stdin=''):
        return docker('exec', '-i', '-u', 'postgres', '-e', 'PGOPTIONS=-c wal_compression=' + codec,
                      '-w', '/tmp', cid, *args, stdin=stdin)

    def query(sql):
        return execute('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', stdin=sql + '\n')

    def cpu():
        return int(execute('awk', '$1=="usage_usec" {print $2}', '/sys/fs/cgroup/cpu.stat'))

    settings = query('SHOW wal_compression; SHOW fsync; SHOW synchronous_commit; SHOW full_page_writes;'
                     ' SHOW data_checksums; SHOW track_io_timing; SHOW shared_buffers;')
    require(settings.splitlines() == [codec, 'on', 'on', 'on', 'on', 'on', '512MB'],
            'Unexpected effective settings')
    if suite == 'phase1':
        clients, count, script = 2, 1000, ['-N']
        execute('pgbench', '-i', '-s', '1')
    else:
        clients, count, script = 4, 3000, ['-f', 'txn.sql']
        workload = Path(__file__).parent
        query((workload / 'setup.sql').read_text())
        execute('sh', '-ec', 'cat > txn.sql', stdin=(workload / 'txn.sql').read_text())
    args = ['-n', '-c', str(clients), '-j', str(clients), *script]
    execute('pgbench', '--random-seed=17', *args, '-t', str(200 // clients))
    query('CHECKPOINT;')
    for index, stage in enumerate(('checkpoint', 'follow_on')):
        start, base_fpi, checkpoints = query(
            'SELECT pg_current_wal_insert_lsn(),wal_fpi,checkpoint_lsn '
            'FROM pg_stat_wal CROSS JOIN pg_control_checkpoint();').split('|')
        require(re.fullmatch('[0-9A-F]+/[0-9A-F]+', start), 'WAL start missing')
        prefix = f'bench_{seed}_{slot}_{index}'
        initial_cpu = cpu()
        result = execute('pgbench', '--random-seed=' + str(seed + index * 1000),
                         *args, '-t', str(count), '-l', '--log-prefix=' + prefix)
        used_cpu = cpu() - initial_cpu
        wal, final_fpi, final_checkpoints = query(
            f"SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'{start}'),"
            "wal_fpi,checkpoint_lsn FROM pg_stat_wal CROSS JOIN pg_control_checkpoint();").split('|')
        fpi = int(final_fpi) - int(base_fpi)
        rate = re.search(r'^tps = ([\d.]+) ', result, re.M)
        require(rate and 'number of failed transactions: 0 ' in result, 'Transaction failed')
        done = clients * count
        require(re.search(rf'^number of transactions actually processed: {done}(?:/{done})?$', result, re.M),
                'Incomplete transaction count')
        require(checkpoints == final_checkpoints, 'Extra checkpoint')
        times = [int(v) for v in execute('sh', '-ec', "awk '{print $3}' " + prefix + '.*').split()]
        require(len(times) == count * clients and min(times) > 0 and int(wal) > 0 and used_cpu > 0 and fpi >= 0,
                'Incomplete sample')
        rows = query('SELECT count(*) FROM pgbench_history;' if suite == 'phase1' else
                     "SELECT count(*) FROM public.wal_fixture_audit WHERE event_type='fixture.rescheduled';")
        require(int(rows) == 200 + count * clients * (index + 1), 'Unexpected commit count')
        yield stage, times, float(rate[1]), int(wal), fpi, used_cpu


def run(cid, args):
    for _ in range(120):
        try:
            if docker('exec', '-u', 'postgres', cid, 'cat', '/proc/1/comm') == 'postgres':
                version = docker('exec', '-u', 'postgres', cid, 'psql', '-XqAtc', 'SHOW server_version_num')
                break
        except RuntimeError:
            pass
        time.sleep(.25)
    else:
        raise RuntimeError('Database readiness timeout')
    require(re.fullmatch('16[0-9]{4}', version), 'Unexpected PostgreSQL version')
    print(json.dumps(dict(suite=args.suite, pg_version=version, seed=args.seed,
                          cpu=1.25, mem_mib=3328, rounds=args.rounds)), flush=True)
    by_group = {}
    for offset, order in enumerate(orders(args.seed, args.rounds)):
        seed = 41 + offset
        for slot, codec in enumerate(order):
            for row in measure(cid, codec, args.suite, seed, slot):
                stage, times, rate, wal, fpi, cpu = row
                by_group.setdefault((stage, codec), []).append(row)
                print(json.dumps(dict(seed=seed, slot=slot, codec=codec, stage=stage,
                                      **report(times, [rate], wal, fpi, cpu))), flush=True)
    for (stage, codec), rows in sorted(by_group.items()):
        times = [t for row in rows for t in row[1]]
        aggregate = report(times, [r[2] for r in rows], *(sum(r[i] for r in rows) for i in (3, 4, 5)))
        print(json.dumps(dict(summary=True, codec=codec, stage=stage, **aggregate)), flush=True)


def replay(cid):
    """Exercise WAL from both codecs after a forced database stop, then roll back."""
    def execute(*args, stdin=''):
        return docker('exec', '-i', '-u', 'postgres', '-w', '/tmp', cid, *args, stdin=stdin)

    def query(sql):
        return execute('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', stdin=sql + '\n')

    def start(codec):
        config = [f for f in FLAGS if not f.startswith('wal_compression=')]
        config.append('wal_compression=' + codec)
        execute('pg_ctl', '-w', '-l', '/dev/null', '-o', '-c ' + ' -c '.join(config), 'start')
        active = query('SHOW wal_compression; SHOW fsync; SHOW full_page_writes;'
                       ' SHOW synchronous_commit; SHOW data_checksums;')
        require(active.splitlines() == [codec, 'on', 'on', 'on', 'on'], 'Unsafe recovery settings')

    execute('initdb', '--data-checksums', '--auth-local=peer', '--auth-host=reject')
    start('zstd')
    query("""CREATE EXTENSION pg_walinspect;
        CREATE TABLE replay_fixture AS
        SELECT id, 0 AS revision, repeat('x', 180) AS pad FROM generate_series(1, 4000) AS n(id);""")
    for cycle, codec in enumerate(('lz4', 'zstd'), 1):
        # Freeze before CHECKPOINT so a scan cannot log hint-bit images for
        # both halves under the first codec on a checksummed cluster.
        images = query(r"""
            VACUUM (FREEZE, ANALYZE) replay_fixture;
            CHECKPOINT;
            SELECT pg_current_wal_insert_lsn() AS start_lsn \gset
            SET wal_compression = zstd;
            UPDATE replay_fixture SET revision = revision + 1 WHERE id <= 2000;
            SET wal_compression = lz4;
            UPDATE replay_fixture SET revision = revision + 1 WHERE id > 2000;
            SELECT count(*) FILTER (WHERE 'COMPRESS_ZSTD' = ANY(block_fpi_info)),
                   count(*) FILTER (WHERE 'COMPRESS_LZ4' = ANY(block_fpi_info))
            FROM pg_get_wal_block_info(:'start_lsn', pg_current_wal_flush_lsn(), false)
            WHERE relfilenode = pg_relation_filenode('replay_fixture');
        """)
        zstd, lz4 = map(int, images.split('|'))
        require(zstd > 0 and lz4 > 0, 'Missing compressed full-page images')
        execute('pg_ctl', '-m', 'immediate', '-w', 'stop')
        start(codec)
        recovered = query("SELECT count(*), count(DISTINCT id), min(revision), max(revision),"
                          " bool_and(pad = repeat('x', 180)) FROM replay_fixture;")
        require(recovered == f'4000|4000|{cycle}|{cycle}|t', 'Committed changes missing')
        print(json.dumps(dict(restart_codec=codec, recovered_rows=4000,
                              zstd_images=zstd, lz4_images=lz4)), flush=True)
    execute('pg_ctl', '-m', 'fast', '-w', 'stop')
    execute('pg_checksums', '--check')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--suite', choices=['phase1', 'writes', 'replay'], required=True)
    parser.add_argument('--rounds', choices=[4, 8, 12], type=int, default=4)
    parser.add_argument('--seed', type=int, default=20261216)
    args = parser.parse_args()
    endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
    require(os.environ.get('DOCKER_HOST', endpoint).startswith('unix:///') and endpoint.startswith('unix:///'), 'Local Docker required')
    DOCKER.extend(['--host', os.environ.get('DOCKER_HOST', endpoint)])
    flags = [item for flag in FLAGS for item in ('-c', flag)]
    # The replay drill restarts its own disposable postmaster under Docker init.
    if args.suite == 'replay':
        command = ['--init', '-e', 'PGDATA=/var/lib/postgresql/data/fixture',
                   '--entrypoint', 'sleep', IMAGE, '180']
    else:
        command = ['-e', 'POSTGRES_INITDB_ARGS=--data-checksums --auth-local=peer --auth-host=scram-sha-256',
                   '--entrypoint', 'sh', IMAGE, '-ec',
                   'export POSTGRES_PASSWORD="$(head -c 36 /dev/urandom | base64)"\n'
                   'exec docker-entrypoint.sh "$@"', 'init', 'postgres', *flags]
    volumes = []
    with tempfile.TemporaryDirectory() as temp:
        file = Path(temp) / 'cid'
        try:
            cid = docker('run', '--rm', '--detach', '--pull=never', '--cidfile', str(file),
                         '--network=none', '--log-driver=none', '--security-opt=no-new-privileges:true',
                         '--tmpfs', '/tmp:rw,nodev,noexec,nosuid,size=96m,mode=1777',
                         '--memory=3328m', '--cpus=1.25', '--pids-limit=160',
                         *command)
            require(re.fullmatch('[0-9a-f]{64}', cid) and cid == file.read_text().strip(),
                    'Unverified container')
            mounts = json.loads(docker('inspect', '--format', '{{json .Mounts}}', cid))
            volumes = [m['Name'] for m in mounts if m['Type'] == 'volume' and m.get('Driver') == 'local' and
                       m['Destination'] == '/var/lib/postgresql/data']
            require(len(volumes) == 1 and re.fullmatch('[0-9a-f]{64}', volumes[0]),
                    'Expected a fresh anonymous database volume')
            if args.suite == 'replay':
                replay(cid)
            else:
                run(cid, args)
        finally:
            for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, signal.SIG_IGN)
            if file.exists():
                owned = file.read_text().strip()
                require(re.fullmatch('[0-9a-f]{64}', owned), 'Check container cleanup')
                if docker('ps', '-aq', '--no-trunc', '--filter', 'id=' + owned) == owned:
                    docker('stop', '--time=15', owned)
                for _ in range(40):
                    if not docker('ps', '-aq', '--no-trunc', '--filter', 'id=' + owned) and not any(
                            docker('volume', 'ls', '-q', '--filter', 'name=' + v) for v in volumes):
                        break
                    time.sleep(.25)
                else:
                    raise RuntimeError('Check disposable fixture cleanup')


def interrupted(*_):
    raise KeyboardInterrupt()


if __name__ == '__main__':
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupted)
    try:
        main()
    except Exception as error:
        sys.exit(str(error) if isinstance(error, RuntimeError) else type(error).__name__)
