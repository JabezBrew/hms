import json
from pathlib import Path
import runpy
import subprocess
import sys

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / 'free-testing' / 'wal' / 'benchmark.py'
BENCHMARK = runpy.run_path(str(SCRIPT))


def test_wal_comparison_balances_codec_order_and_pairs():
    orders = list(BENCHMARK['orders'](20261216, 8))
    codecs = {'off', 'pglz', 'zstd', 'lz4'}
    assert len(orders) == 8
    assert orders == list(BENCHMARK['orders'](20261216, 8))
    for group in (orders[:4], orders[4:]):
        assert all(set(row) == codecs for row in group)
        assert all(set(slot) == codecs for slot in zip(*group))
        assert len({pair for row in group for pair in zip(row, row[1:])}) == 12


def test_wal_summary_pools_nearest_ranks_and_uses_median_rate():
    result = BENCHMARK['report'](range(100, 0, -1), [5, 6, 100, 7], 4200, 3, 1530)
    assert result == {
        'tx': 100, 'errors': 0, 'median_tps': 6.5, 'wal_bytes': 4200, 'full_page_images': 3,
        'cpu_us_per_tx': 15.3, 'p50_ms': 0.05, 'p95_ms': 0.095, 'p99_ms': 0.099,
    }


@pytest.mark.parametrize('suite', ['phase1', 'writes', 'replay'])
def test_wal_fixture_refuses_nonlocal_docker_context(monkeypatch, tmp_path, suite):
    calls = tmp_path / 'calls'
    fake = tmp_path / 'docker'
    fake.write_text(f'#!{sys.executable}\n' + """
import json
from pathlib import Path
import sys

with Path(__file__).with_name('calls').open('a') as log:
    print(json.dumps(sys.argv[1:3]), file=log)
print('tcp://example.invalid')
""")
    fake.chmod(0o700)
    monkeypatch.setenv('PATH', str(tmp_path))
    monkeypatch.delenv('DOCKER_HOST', raising=False)
    result = subprocess.run([sys.executable, str(SCRIPT), '--suite', suite],
                            capture_output=True, text=True)
    assert result.returncode != 0
    assert result.stderr.strip() == 'Local Docker required'
    assert not result.stdout
    assert json.loads(calls.read_text()) == ['context', 'inspect']
