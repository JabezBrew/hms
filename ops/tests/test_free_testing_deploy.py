from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import runpy
import shutil
import stat
import subprocess
import sys
from urllib.parse import urlsplit

import pytest
from test_prebuilt_free_wrapper import REVISION, commands, wrapper

ROOT = Path(__file__).resolve().parents[2]
KIT = ROOT / 'ops' / 'free-testing'
SPEC = importlib.util.spec_from_file_location('free_testing_env', KIT / 'prepare-env.py')
ENV_MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ENV_MODULE)


def generate(path):
    return subprocess.run(
        [sys.executable, str(KIT / 'prepare-env.py'), '--domain', 'staging.example.test',
         '--admin-email', 'tester@example.test', '--output', str(path)],
        capture_output=True, text=True, check=False,
    )


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker CLI not installed')
@pytest.mark.parametrize('profile', ['direct', 'free', 'tunnel'])
@pytest.mark.parametrize('disabled', [False, True])
def test_realtime_listener_uses_only_the_local_database(tmp_path, profile, disabled):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    settings = ENV_MODULE.read_env(path)
    key = 'HMS_DIRECT_DATABASE_URL'
    assert key not in settings
    settings.update(DB_USER='test_user', DB_NAME='test_db')
    command = ['docker', 'compose', '--env-file', str(path), '-f', str(ROOT / 'ops/compose-v2/compose.yml')]
    if disabled:
        settings[key] = ''
    if profile in ('free', 'tunnel'):
        command.extend(['-f', str(KIT / 'compose.yml')])
    if profile == 'tunnel':
        command.extend(['--profile', 'tunnel'])
    path.write_text(''.join(f'{k}={v}\n' for k, v in settings.items()))
    env = {k: v for k, v in os.environ.items() if k not in settings and not k.startswith(('HMS_', 'COMPOSE_'))}
    result = subprocess.run([*command, 'config', '--format', 'json'], capture_output=True, text=True, env=env)
    if result.returncode:
        pytest.fail('Compose validation failed, private model withheld')
    services = json.loads(result.stdout)['services']
    assert {name for name, service in services.items() if key in service.get('environment', {})} == {'hms-api'}
    api = services['hms-api']['environment']
    assert api['HMS_DATABASE_POOL_MODE'] == 'transaction'
    if disabled:
        if api[key] != '':
            pytest.fail('The sampler should have been selected')
    else:
        direct = urlsplit(api[key])
        assert (direct.hostname, direct.port) == ('db', 5432)
        if api[key] != services['hms-migrator']['environment']['HMS_DATABASE_URL']:
            pytest.fail('Listener and local migrator differ')
    for service in ('hms-api', 'hms-worker'):
        pooled = urlsplit(services[service]['environment']['HMS_DATABASE_URL'])
        assert (pooled.hostname, pooled.port) == ('pgbouncer', 6432)


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker CLI not installed')
@pytest.mark.parametrize('free_testing', [False, True])
@pytest.mark.parametrize('configured', [False, True], ids=['legacy-file', 'custom-limits'])
def test_compose_transaction_settings_are_synchronized(tmp_path, free_testing, configured):
    base = ROOT / 'ops/compose-v2'
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    values = ENV_MODULE.read_env(path)
    expected = {
        'HMS_DATABASE_MAX_CONNECTIONS': '10', 'HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS': '3',
        'HMS_DATABASE_STATEMENT_TIMEOUT_MS': '3000', 'HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS': '8000',
    }
    assert {key: values.pop(key) for key in expected} == expected
    if configured:
        expected.update(HMS_DATABASE_MAX_CONNECTIONS='9', HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS='4',
                        HMS_DATABASE_STATEMENT_TIMEOUT_MS='2456', HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS='7654')
        values.update(expected)
    path.write_text(''.join(f'{k}={v}\n' for k, v in values.items()))
    command = ['docker', 'compose', '--env-file', str(path), '-f', str(base / 'compose.yml')]
    if free_testing:
        command.extend(['-f', str(KIT / 'compose.yml')])
    env = {k: v for k, v in os.environ.items() if k not in values and not k.startswith(('HMS_', 'COMPOSE_'))}
    result = subprocess.run([*command, 'config', '--format', 'json'], capture_output=True, text=True, env=env)
    if result.returncode:
        pytest.fail('Compose validation failed, private model withheld')
    services = json.loads(result.stdout)['services']
    runpy.run_path(str(base / 'database_pools.py'))['validate_database_pools'](services)
    for service in ('pgbouncer', 'hms-api'):
        assert {key: services[service]['environment'][key] for key in expected} == expected
    for service in ('hms-migrator', 'hms-worker'):
        assert not set(expected).difference({'HMS_DATABASE_MAX_CONNECTIONS'}).intersection(services[service]['environment'])


@pytest.mark.parametrize('key,value,valid', [
    ('HMS_DATABASE_STATEMENT_TIMEOUT_MS', '0', False),
    ('HMS_DATABASE_STATEMENT_TIMEOUT_MS', '1; private-sentinel', False),
    ('HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS', '2147483648', False),
    ('HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS', '2147483647', True),
    ('HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS', '0', False),
    ('HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS', '17', True),
    ('HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS', '18', False),
    ('PGBOUNCER_RESERVE_POOL_SIZE', '0', True),
    ('PGBOUNCER_DEFAULT_POOL_SIZE', '3', False),
    ('PGBOUNCER_MAX_CLIENT_CONN', '21', False),
    ('PGBOUNCER_MAX_CLIENT_CONN', '22', True),
    ('PGBOUNCER_MAX_PREPARED_STATEMENTS', '0', False),
    ('POSTGRESQL_DATABASE', 'hms_clinical', False),
    ('POSTGRESQL_DATABASE', 'hMs_Auth', False),
    ('POSTGRESQL_DATABASE', 'hms_background', False),
    ('POSTGRESQL_DATABASE', 'private-sentinel host=other', False),
])
def test_transaction_guard_enforces_private_connection_budgets(key, value, valid):
    base = ROOT / 'ops/compose-v2'
    env = {k: v for k, v in ENV_MODULE.read_env(base / 'env.example').items()
           if k.startswith(('HMS_DATABASE_', 'HMS_BACKGROUND_DATABASE_', 'HMS_WORKER_DATABASE_', 'PGBOUNCER_'))}
    env['POSTGRESQL_DATABASE'] = 'synthetic'
    env[key] = value
    env['PGBOUNCER_DATABASE'] = env['POSTGRESQL_DATABASE']
    result = subprocess.run(['/bin/sh', str(base / 'pgbouncer-pools.sh'), '--check'],
                            capture_output=True, text=True, env=env)
    assert (result.returncode == 0) is valid
    assert not result.stdout and 'private-sentinel' not in result.stderr


def test_private_listener_can_be_disabled_without_ambient_or_custom_urls(tmp_path, monkeypatch):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    key = 'HMS_DIRECT_DATABASE_URL'
    monkeypatch.setenv(key, '')
    with pytest.raises(ValueError, match=key):
        ENV_MODULE.validate(path, False)
    path.write_text(path.read_text() + f'{key}=\n')
    ENV_MODULE.validate(path, False)
    monkeypatch.delenv(key)
    path.write_text(path.read_text().replace(f'\n{key}=\n', f'\n{key}=postgres://pgbouncer:6432\n'))
    with pytest.raises(ValueError, match=key):
        ENV_MODULE.validate(path, False)


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker CLI not installed')
@pytest.mark.parametrize('free_testing', [False, True], ids=['direct', 'tunnel'])
@pytest.mark.parametrize('configured', [None, '200', '320'], ids=['legacy-env', 'default', 'override'])
def test_transaction_pool_prepared_statement_limit(tmp_path, free_testing, configured):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    key = 'PGBOUNCER_MAX_PREPARED_STATEMENTS'
    values = ENV_MODULE.read_env(path)
    assert values.get(key) == '200'
    env = {k: v for k, v in os.environ.items() if k not in values and not k.startswith('COMPOSE_')}
    if configured is None:
        del values[key]  # Existing private files predate this setting.
    else:
        values[key] = configured
    path.write_text(''.join(f'{k}={v}\n' for k, v in values.items()))
    command = ['docker', 'compose', '--env-file', str(path), '-f', str(ROOT / 'ops/compose-v2/compose.yml')]
    if free_testing:
        command.extend(['-f', str(KIT / 'compose.yml'), '--profile', 'tunnel'])
    result = subprocess.run([*command, 'config', '--format', 'json'],
                            capture_output=True, text=True, env=env)
    if result.returncode:
        pytest.fail('Compose validation failed, private model withheld')
    pool = json.loads(result.stdout)['services']['pgbouncer']['environment']
    assert pool['PGBOUNCER_POOL_MODE'] == 'transaction'
    assert pool[key] == (configured or '200')


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker CLI not installed')
@pytest.mark.parametrize('profile', ['direct', 'free', 'tunnel'])
@pytest.mark.parametrize('redis', [False, True], ids=['single-node', 'redis-scale'])
@pytest.mark.parametrize('limits', ['defaults', 'blank', 'overrides'])
def test_compose_postgres_tuning_and_edge_protocols(tmp_path, profile, redis, limits):
    base = ROOT / 'ops/compose-v2'
    free_testing = profile != 'direct'
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    values = ENV_MODULE.read_env(path)
    assert values['HMS_REDIS_ADDR'] == ''
    command = ['docker', 'compose']
    if redis:
        values['HMS_REDIS_ADDR'] = 'redis:6379'
        command.extend(['--env-file', str((KIT if free_testing else base) / 'redis-scale.defaults')])
    command.extend(['--env-file', str(path), '-f', str(base / 'compose.yml')])
    if free_testing:
        command.extend(['-f', str(KIT / 'compose.yml')])
    if profile == 'tunnel':
        command.extend(['--profile', 'tunnel'])
    if redis:
        command.extend(['--profile', 'redis-scale'])

    # Isolate the generated fixture from operator settings, including optional
    # tuning keys which need not be present in the private env file.
    env = {key: value for key, value in os.environ.items()
           if key not in values and not key.startswith(('POSTGRES_', 'REDIS_SCALE_', 'COMPOSE_'))}
    budget_mib = 3328 if free_testing else 1456
    memory_mib = budget_mib - (256 if redis else 0)
    cpus = 1.0 if redis else 1.25
    expected = {
        'shared_buffers': '512MB' if free_testing else '256MB',
        'effective_cache_size': '2GB' if free_testing else '1GB',
        'work_mem': '8MB', 'maintenance_work_mem': '128MB',
        'max_connections': '60', 'checkpoint_completion_target': '0.9',
        'checkpoint_timeout': '15min', 'max_wal_size': '1GB', 'min_wal_size': '128MB',
        'wal_compression': 'zstd', 'random_page_cost': '1.1',
        'effective_io_concurrency': '200', 'track_io_timing': 'on',
        'shared_preload_libraries': 'pg_stat_statements',
        'pg_stat_statements.max': '10000', 'pg_stat_statements.track': 'top',
        'log_statement': 'none', 'log_min_duration_statement': '-1',
        'log_min_error_statement': 'panic', 'log_parameter_max_length': '0',
        'log_parameter_max_length_on_error': '0',
    }
    if limits == 'blank':
        values.update(POSTGRES_MEM_LIMIT='', POSTGRES_CPUS='', POSTGRES_WAL_COMPRESSION='')
    elif limits == 'overrides':
        memory_mib = 4096
        cpus = 1.5
        overrides = {
            'shared_buffers': '1GB', 'effective_cache_size': '3GB',
            'work_mem': '4MB', 'maintenance_work_mem': '256MB',
            'checkpoint_timeout': '10min', 'max_wal_size': '2GB', 'min_wal_size': '256MB',
        }
        values.update({f'POSTGRES_{key.upper()}': value for key, value in overrides.items()})
        values.update(POSTGRES_MEM_LIMIT=f'{memory_mib}m', POSTGRES_CPUS=str(cpus), PG_STAT_STATEMENTS_MAX='15000')
        values['POSTGRES_WAL_COMPRESSION'] = 'lz4'
        if free_testing:
            expected['wal_compression'] = 'lz4'
        expected.update(overrides)
        expected['pg_stat_statements.max'] = '15000'

    path.write_text(''.join(f'{k}={v}\n' for k, v in values.items()))
    result = subprocess.run([*command, 'config', '--format', 'json'],
                            capture_output=True, text=True, env=env)
    if result.returncode:
        pytest.fail('Compose validation failed, private model withheld')
    services = json.loads(result.stdout)['services']
    assert int(services['db']['mem_limit']) == memory_mib * 1024 ** 2
    assert float(services['db']['cpus']) == cpus
    active_names = set(services)
    assert ('cloudflared' in active_names) == (profile == 'tunnel')
    assert ('redis' in active_names) is redis
    for name in ('hms-api', 'hms-worker', 'hms-migrator'):
        assert services[name]['environment']['HMS_REDIS_ADDR'] == values['HMS_REDIS_ADDR']
    if redis:
        cache = services['redis']
        assert cache['profiles'] == ['redis-scale']
        assert int(cache['mem_limit']) == 256 * 1024 ** 2
        assert float(cache['cpus']) == 0.25
        assert not cache.get('ports')
        assert set(cache['networks']) == {'internal'}
        assert any(v.get('source') == 'redis_data' and v['target'] == '/data' for v in cache['volumes'])
    args = services['db']['command']
    assert args[0] == 'postgres'
    assert args[1::2] == ['-c'] * len(args[2::2])
    settings = dict(arg.split('=', 1) for arg in args[2::2])
    assert len(settings) == len(args[2::2])  # Reject duplicate, last-wins flags.
    for key, value in expected.items():
        assert settings[key] == value, key
    for key in ('fsync', 'full_page_writes', 'synchronous_commit'):
        assert settings.get(key, 'on') == 'on', key
    if free_testing and limits == 'defaults' and not redis:
        benchmark = runpy.run_path(str(KIT / 'wal/benchmark.py'))
        assert services['db']['image'] == benchmark['IMAGE']
        assert services['db']['environment']['POSTGRES_INITDB_ARGS'] == '--data-checksums'
        # The benchmark only accepts local sockets inside its own container.
        assert sorted(benchmark['FLAGS']) == sorted([*args[2::2], 'listen_addresses='])

    edge = services['caddy']
    ports = {(p.get('host_ip'), int(p['published']), p['target'], p['protocol'])
             for p in edge['ports']}
    if free_testing:
        assert ports == {('127.0.0.1', 8088, 80, 'tcp')}
    else:
        assert ports == {(None, 80, 80, 'tcp'), (None, 443, 443, 'tcp'), (None, 443, 443, 'udp')}
    mounted = next(v['source'] for v in edge['volumes'] if v['target'] == '/etc/caddy/Caddyfile')
    caddyfile = (KIT if free_testing else base) / 'Caddyfile'
    assert Path(mounted).resolve() == caddyfile.resolve()
    protocols = [line.split()[1:] for line in caddyfile.read_text().splitlines()
                 if line.strip().startswith('protocols ')]
    assert protocols == [['h1', 'h2'] if free_testing else ['h1', 'h2', 'h3']]


def test_generation_protects_credentials_and_preserves_existing_settings(tmp_path):
    first, second = tmp_path / '.env', tmp_path / 'other.env'
    result = generate(first)
    assert result.returncode == 0, result.stderr
    assert stat.S_IMODE(first.stat().st_mode) == 0o600
    values = ENV_MODULE.read_env(first)
    ENV_MODULE.validate(first, False)
    assert generate(second).returncode == 0
    other_values = ENV_MODULE.read_env(second)
    for key in ('DB_PASSWORD', 'HMS_JWT_SECRET', 'HMS_BOOTSTRAP_ADMIN_PASSWORD'):
        assert values[key] != other_values[key]
        assert values[key] not in result.stdout + result.stderr
    before = first.read_bytes()
    assert generate(first).returncode != 0
    assert first.read_bytes() == before


@pytest.mark.parametrize('setting', [
    'HMS_ENV=production', 'HMS_SEED_DEMO_DATA=false', 'HMS_DEMO_SEED_PROFILE=off',
    'HMS_DEMO_SEED_PROFILE=large',
    'COMPOSE_PROJECT_NAME=production', 'HMS_COOKIE_SECURE=false',
    'DB_PASSWORD=CHANGE_ME', 'HMS_TEST_HTTP_PORT=80',
    'HMS_REDIS_ADDR=external.example.test:6379',
])
def test_unsafe_or_non_synthetic_env_is_rejected(tmp_path, setting):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    key = setting.split('=')[0]
    path.write_text('\n'.join(setting if line.startswith(key + '=') else line
                              for line in path.read_text().splitlines()))
    with pytest.raises(ValueError):
        ENV_MODULE.validate(path, False)


@pytest.mark.parametrize('value', ['', 'zstd', 'lz4'])
def test_wal_compression_from_private_profile_only(tmp_path, monkeypatch, value):
    key = 'POSTGRES_WAL_COMPRESSION'
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    path.write_text(path.read_text() + f'{key}={value}\n')
    monkeypatch.delenv(key, raising=False)
    ENV_MODULE.validate(path, False)
    monkeypatch.setenv(key, 'zstd' if value == 'lz4' else 'lz4')
    with pytest.raises(ValueError, match=key):
        ENV_MODULE.validate(path, False)


@pytest.mark.parametrize('setting', [
    'POSTGRES_WAL_COMPRESSION=off', 'POSTGRES_WAL_COMPRESSION=pglz',
    ' POSTGRES_WAL_COMPRESSION=off', 'export POSTGRES_WAL_COMPRESSION=off',
])
def test_unapproved_wal_compression_is_rejected(tmp_path, setting):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    path.write_text(path.read_text() + setting + '\n')
    with pytest.raises(ValueError):
        ENV_MODULE.validate(path, False)


def test_redis_selection_is_bound_to_the_private_profile(tmp_path, monkeypatch):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    monkeypatch.delenv('COMPOSE_PROFILES', raising=False)
    monkeypatch.setenv('HMS_REDIS_ADDR', 'redis:6379')
    with pytest.raises(ValueError, match='HMS_REDIS_ADDR'):
        ENV_MODULE.validate(path, False)
    path.write_text(path.read_text().replace('HMS_REDIS_ADDR=', 'HMS_REDIS_ADDR=redis:6379'))
    ENV_MODULE.validate(path, False)
    monkeypatch.setenv('COMPOSE_PROFILES', 'redis-scale')
    with pytest.raises(ValueError, match='COMPOSE_PROFILES'):
        ENV_MODULE.validate(path, False)
    monkeypatch.delenv('COMPOSE_PROFILES')
    path.write_text(path.read_text() + 'COMPOSE_PROFILES=redis-scale\n')
    with pytest.raises(ValueError, match='COMPOSE_PROFILES'):
        ENV_MODULE.validate(path, False)


def test_redis_budget_defaults_cannot_be_replaced_by_private_or_shell_keys(tmp_path, monkeypatch):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    monkeypatch.setenv('REDIS_SCALE_POSTGRES_CPUS', '2.0')
    with pytest.raises(ValueError, match='POSTGRES_CPUS'):
        ENV_MODULE.validate(path, False)
    monkeypatch.delenv('REDIS_SCALE_POSTGRES_CPUS')
    path.write_text(path.read_text() + 'REDIS_SCALE_POSTGRES_MEM_LIMIT=4096m\n')
    with pytest.raises(ValueError, match='POSTGRES_MEM_LIMIT'):
        ENV_MODULE.validate(path, False)


def test_shell_cannot_enable_reseeding_on_upgrade(tmp_path, monkeypatch):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    path.write_text(path.read_text().replace('HMS_SEED_DEMO_DATA=true', 'HMS_SEED_DEMO_DATA=false')
                    .replace('HMS_DEMO_SEED_PROFILE=smoke', 'HMS_DEMO_SEED_PROFILE=off'))
    monkeypatch.setenv('HMS_DEMO_SEED_PROFILE', 'smoke')
    monkeypatch.setenv('HMS_SEED_DEMO_DATA', 'true')
    with pytest.raises(ValueError, match='Shell seed'):
        ENV_MODULE.validate(path, False)


def test_default_deploy_requires_access_team_but_public_mode_does_not(tmp_path):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    with pytest.raises(ValueError, match='CLOUDFLARE_TUNNEL_TOKEN'):
        ENV_MODULE.validate(path, True)
    content = path.read_text().replace('CLOUDFLARE_TUNNEL_TOKEN=', 'CLOUDFLARE_TUNNEL_TOKEN=fixture-token')
    path.write_text(content)
    with pytest.raises(ValueError, match='HMS_TEST_ACCESS_TEAM_DOMAIN'):
        ENV_MODULE.validate(path, True)
    ENV_MODULE.validate(path, True, public=True)


@pytest.mark.parametrize('mode', [[], ['--local-only'], ['--public']])
@pytest.mark.parametrize('ambient_bundle', [False, True])
def test_oracle_requires_explicit_bundle_before_any_deployment_step(wrapper, mode, ambient_bundle):
    command, env, log, bundle, _ = wrapper
    if ambient_bundle:
        env['HMS_PREBUILT_BUNDLE'] = str(bundle)
    result = subprocess.run([*command[:2], *mode], capture_output=True, text=True, env=env, timeout=10)
    assert result.returncode == 2 and '--prebuilt-bundle' in result.stderr
    assert not log.exists()


def test_local_only_verifies_bundle_and_identity_without_opening_tunnel(wrapper):
    command, env, log, bundle, _ = wrapper
    result = subprocess.run([*command[:2], '--local-only', '--prebuilt-bundle', str(bundle)],
                            capture_output=True, text=True, env=env, timeout=15)
    assert result.returncode == 0, result.stderr
    rows = commands(log)
    assert rows[0][:2] == ['delegate', str(bundle)]
    assert not any(row[0] == 'docker' or '--tunnel' in row for row in rows)
    assert all(row[-1].startswith('http://127.0.0.1:') for row in rows if row[0] == 'curl')
    assert any(row[-1].endswith('/build-info.json') for row in rows if row[0] == 'curl')
    assert rows[-2][:2] == ['verifier', 'verify-containers']
    assert rows[-1][:2] == ['ledger', 'record']
    assert rows[-1][rows[-1].index('--exposure') + 1] == 'local-only'


@pytest.mark.parametrize('origin_status,edge_status,success,tunnel_started', [
    ('401', '401', True, True),
    ('200', '401', False, False),
    ('401', '200', False, True),
])
def test_explicit_public_mode_enforces_origin_and_edge_auth(
        wrapper, origin_status, edge_status, success, tunnel_started):
    command, env, log, _, directory = wrapper
    (directory / 'bin/curl').write_text(f'''#!/bin/sh
case "$*" in
  *health/ready*) exit 0 ;;
  *build-info.json*) printf '%s' '{{"commit":"{REVISION}"}}' ;;
  *http://127.0.0.1:*) printf '{origin_status}' ;;
  *https://*) printf '{edge_status}' ;;
  *) exit 1 ;;
esac
''')
    result = subprocess.run(command, capture_output=True, text=True, env=env, timeout=15)
    assert (result.returncode == 0) is success, result.stderr
    rows = commands(log)
    assert any(item[-2:] == ['--no-deps', 'cloudflared'] and 'up' in item for item in rows) is tunnel_started
    assert any(item[-2:] == ['stop', 'cloudflared'] for item in rows) is (tunnel_started and not success)
    assert any(item[0] == 'ledger' for item in rows) is success
    if not success:
        assert 'anonymous protected API requests to return 401' in result.stderr


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker CLI not installed')
@pytest.mark.parametrize('enabled,profile', [('true', 'smoke'), ('false', 'off')])
def test_effective_compose_is_private_staging_with_same_domain_and_no_monitoring(tmp_path, enabled, profile):
    path = tmp_path / '.env'
    assert generate(path).returncode == 0
    path.write_text(path.read_text().replace('HMS_SEED_DEMO_DATA=true', f'HMS_SEED_DEMO_DATA={enabled}')
                    .replace('HMS_DEMO_SEED_PROFILE=smoke', f'HMS_DEMO_SEED_PROFILE={profile}'))
    ENV_MODULE.validate(path, False)
    env = os.environ.copy()
    # Test the private-file contract independently of the operator's shell.
    for key in ENV_MODULE.read_env(path):
        env.pop(key, None)
    env.pop('COMPOSE_PROFILES', None)
    result = subprocess.run([
        'docker', 'compose', '--env-file', str(path),
        '-f', str(ROOT / 'ops/compose-v2/compose.yml'), '-f', str(KIT / 'compose.yml'),
        'config', '--format', 'json',
    ], capture_output=True, text=True, check=False, env=env)
    assert result.returncode == 0, result.stderr
    config = json.loads(result.stdout)
    services = config['services']
    assert config['name'] == 'hms-free-test'
    assert {'prometheus', 'grafana', 'cloudflared'}.isdisjoint(services)
    for name, service in services.items():
        for port in service.get('ports', []):
            assert name == 'caddy'
            assert port['host_ip'] == '127.0.0.1'
            assert port['published'] == '8088'
        if name.startswith('hms-'):
            assert service['environment']['HMS_ENV'] == 'staging'
    api = services['hms-api']['environment']
    assert api['HMS_COOKIE_SECURE'] == 'true'
    assert api['HMS_ACCOUNT_SETUP_DELIVERY_MODE'] == 'disabled'
    assert api['HMS_WEBAUTHN_RP_ID'] == 'staging.example.test'
    assert api['HMS_WEBAUTHN_RP_ORIGIN'] == 'https://staging.example.test'
    migrator = services['hms-migrator']['environment']
    assert migrator['HMS_DEMO_SEED_PROFILE'] == profile
    assert migrator['HMS_SEED_DEMO_DATA'] == enabled
    assert 'log_min_duration_statement=-1' in services['db']['command']
    assert 'log_parameter_max_length_on_error=0' in services['db']['command']


@pytest.mark.parametrize('missing', ['/', '/api/v2/health/ready', None])
def test_access_requires_challenges_on_both_paths_before_deployment(wrapper, missing):
    command, env, log, bundle, directory = wrapper
    path = Path(env['ENV_FILE'])
    path.write_text(path.read_text().replace(
        'HMS_TEST_ACCESS_TEAM_DOMAIN=', 'HMS_TEST_ACCESS_TEAM_DOMAIN=fixture.cloudflareaccess.com'))
    (directory / 'bin/curl').write_text(f'''#!/bin/sh
case "$*" in
  *https://staging.example.test{missing}) printf '200 ' ;;
  *https://staging.example.test/*) printf '302 https://fixture.cloudflareaccess.com/login' ;;
  *http://127.0.0.1:*/build-info.json) printf '%s' '{{"commit":"{REVISION}"}}' ;;
  *http://127.0.0.1:*/api/v2/health/ready) exit 0 ;;
  *) exit 1 ;;
esac
''')
    result = subprocess.run([*command[:2], '--prebuilt-bundle', str(bundle)],
                            capture_output=True, text=True, env=env, timeout=15)
    if missing:
        assert result.returncode != 0
        assert 'Access login challenge is missing' in result.stderr
        assert not log.exists()
    else:
        assert result.returncode == 0, result.stderr
        rows = commands(log)
        assert any(row[-2:] == ['--no-deps', 'cloudflared'] and 'up' in row for row in rows)
        assert rows[-1][:2] == ['ledger', 'record']
        assert rows[-1][rows[-1].index('--exposure') + 1] == 'access'
        assert '--tunnel' in rows[-1]


def test_env_generation_rejects_shell_or_dotenv_injection(tmp_path):
    path = tmp_path / '.env'
    result = subprocess.run([
        sys.executable, str(KIT / 'prepare-env.py'), '--domain', 'host.test\nDB_PASSWORD=bad',
        '--admin-email', 'tester@example.test', '--output', str(path),
    ], capture_output=True, text=True)
    assert result.returncode != 0
    assert not path.exists()
