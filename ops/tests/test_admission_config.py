import json
import os
from pathlib import Path
import shutil
import subprocess

import pytest


KIT = Path(__file__).resolve().parents[1] / 'compose-v2'
DEFAULTS = {
    'HMS_ADMISSION_CRITICAL_LIMIT': '32',
    'HMS_ADMISSION_OPERATIONAL_LIMIT': '6',
    'HMS_ADMISSION_QUEUE_TIMEOUT_MS': '175',
}


@pytest.mark.skipif(shutil.which('docker') is None, reason='Docker CLI not installed')
@pytest.mark.parametrize('overrides', [
    {},
    dict(zip(DEFAULTS, ['11', '3', '120'])),
    dict(zip(DEFAULTS, ['', '0', '251'])),
], ids=['legacy-defaults', 'overrides', 'invalid-values-reach-api-validation'])
def test_admission_settings_reach_only_the_api(tmp_path, overrides):
    lines = (KIT / 'env.example').read_text().splitlines()
    for key, default in DEFAULTS.items():
        assert f'{key}={default}' in lines
    path = tmp_path / 'synthetic.env'
    settings = [line for line in lines if line.partition('=')[0] not in DEFAULTS]
    settings.extend(f'{key}={value}' for key, value in overrides.items())
    path.write_text('\n'.join(settings) + '\n')
    result = subprocess.run(
        ['docker', 'compose', '--env-file', str(path), '-f', str(KIT / 'compose.yml'),
         'config', '--format', 'json'],
        capture_output=True, text=True, env={'PATH': os.environ['PATH'], 'HOME': os.environ['HOME']},
    )
    if result.returncode:
        pytest.fail('Could not validate the synthetic Compose model')
    services = json.loads(result.stdout)['services']
    effective = {
        name: {k: v for k, v in service.get('environment', {}).items() if k in DEFAULTS}
        for name, service in services.items()
    }
    assert effective.pop('hms-api') == DEFAULTS | overrides
    assert not any(effective.values())
