"""Exercise staging release verification without contacting a host or Docker."""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest


VERIFIER = Path(__file__).resolve().parents[1] / 'gcp-staging' / 'verify-release.py'
BASE_URL = 'https://staging.example.test'
PROJECT = 'hms-release-test'
REVISION = 'a' * 40
OTHER_REVISION = 'b' * 40
SENSITIVE_MARKER = 'private-fixture-data'
CONTAINERS = {'frontend': '1' * 64, 'hms-api': '2' * 64, 'hms-worker': '3' * 64}
IMAGES = {
    'frontend': 'sha256:' + '4' * 64,
    'hms-api': 'sha256:' + '5' * 64,
    'hms-worker': 'sha256:' + '5' * 64,
}
OTHER_IMAGE = 'sha256:' + '6' * 64
OLD_WORKER = '7' * 64
DOCKER_HOST = 'unix:///var/run/docker.sock'
DOCKER_RUNTIME = ('docker', '--host', DOCKER_HOST)
DOCKER_INVENTORY = (*DOCKER_RUNTIME, 'ps', '--all', '--quiet', '--no-trunc', '--filter',
                    f'label=com.docker.compose.project={PROJECT}')


def frontend_metadata(revision=REVISION, mode='production'):
    return {'version': '1.0.0', 'commit': revision, 'branch': None,
            'builtAt': '2026-10-15T00:00:00.000Z', 'mode': mode}


def container_document(service, *, container=None, image=None, running=True):
    return {
        'Id': container or CONTAINERS[service],
        'Image': image or IMAGES[service],
        'Project': PROJECT,
        'Service': service,
        'Oneoff': 'False',
        'Status': 'running' if running else 'exited',
        'Running': running,
        'Health': 'healthy' if running else 'unhealthy',
        'StartedAt': '2026-10-15T00:00:00.000000000Z',
        'BuildStamps': [] if service == 'frontend' else [f'HMS_BUILD_SHA={REVISION}'],
    }


def image_document(image, *, revision=REVISION, component=None):
    return {'Id': image, 'Revision': revision,
            'Component': component or ('frontend' if image == IMAGES['frontend'] else 'rust')}


class Response(io.BytesIO):
    def __init__(self, body, *, status=200, content_type='application/json'):
        if isinstance(body, dict):
            body = json.dumps(body)
        super().__init__(body.encode())
        self.status = status
        self.headers = Message()
        self.headers['Content-Type'] = content_type

    def getcode(self):
        return self.status

    def geturl(self):
        return self.url


@pytest.fixture
def release_check(monkeypatch, capsys):
    spec = importlib.util.spec_from_file_location('verify_gcp_release', VERIFIER)
    assert spec and spec.loader
    verifier = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, verifier)
    monkeypatch.delenv('DOCKER_HOST', raising=False)
    monkeypatch.delenv('DOCKER_CONTEXT', raising=False)
    spec.loader.exec_module(verifier)

    containers = {container: container_document(service) for service, container in CONTAINERS.items()}
    images = {image: image_document(image) for image in IMAGES.values()}
    responses = {
        f'{BASE_URL}/build-info.json': Response(frontend_metadata()),
        f'{BASE_URL}/api/v2/health/ready': Response({
            'data': {'service': 'hms-api', 'status': 'ready', 'version': '1.0.0',
                     'started_at': '2026-10-15T00:00:00Z',
                     'dependencies': [{'name': name, 'ready': True} for name in ('postgres', 'redis')]},
        }),
    }
    docker_calls = []
    docker_failures = {}
    http_requests = []

    def run_docker(argv, **kwargs):
        command = tuple(argv)
        docker_calls.append(command)
        assert not kwargs.get('shell')
        if command in docker_failures:
            raise docker_failures[command]
        operation = command[3:5]
        if command == ('docker', 'context', 'inspect', '--format', '{{json .Endpoints}}'):
            payload = json.dumps({'docker': {'Host': DOCKER_HOST}})
        elif command == DOCKER_INVENTORY:
            payload = '\n'.join(containers)
        elif command[:3] == DOCKER_RUNTIME and operation in {('container', 'inspect'), ('image', 'inspect')}:
            assert command[5] == '--format'
            assert command[6] != '{{json .}}'
            documents = containers if operation[0] == 'container' else images
            payload = '\n'.join(json.dumps(documents[identifier]) for identifier in command[7:])
        else:
            pytest.fail(f'unexpected command {command!r}')
        return subprocess.CompletedProcess(argv, 0, (payload + '\n').encode(), b'')

    def open_http(request):
        http_requests.append(request)
        response = responses[request_origin_path(request)]
        response.url = request.full_url
        return response

    monkeypatch.setattr(verifier, 'subprocess', SimpleNamespace(
        run=run_docker, DEVNULL=subprocess.DEVNULL, SubprocessError=subprocess.SubprocessError,
    ))
    monkeypatch.setattr(verifier, 'open_http', open_http)

    def run(revision=REVISION):
        try:
            status = verifier.main(['--revision', revision, '--base-url', BASE_URL,
                                    '--compose-project', PROJECT])
        except SystemExit as error:
            status = error.code
        captured = capsys.readouterr()
        return subprocess.CompletedProcess([], status, captured.out, captured.err)

    return SimpleNamespace(run=run, containers=containers, images=images, responses=responses,
                           docker_calls=docker_calls, docker_failures=docker_failures,
                           http_requests=http_requests)


def test_matching_public_release_and_running_images_pass(release_check):
    result = release_check.run()

    assert result.returncode == 0, result.stderr
    requests = release_check.http_requests
    assert {request_origin_path(request) for request in requests} == {
        f'{BASE_URL}/build-info.json', f'{BASE_URL}/api/v2/health/ready',
    }
    for request in requests:
        assert 'no-cache' in request.get_header('Cache-control')
        assert parse_qs(urlsplit(request.full_url).query)['hms_verify'][0]
    assert inspected_ids(release_check.docker_calls, 'container') == set(CONTAINERS.values())
    assert inspected_ids(release_check.docker_calls, 'image') == set(IMAGES.values())


def inspected_ids(commands, kind):
    return {identifier for command in commands if command[3:5] == (kind, 'inspect')
            for identifier in command[7:]}


def request_origin_path(request):
    return urlsplit(request.full_url)._replace(query='').geturl()


@pytest.mark.parametrize('body, status, content_type', [
    (f'<!doctype html><title>{SENSITIVE_MARKER}</title>', 200, 'text/html'),
    ({'mode': 'production'}, 200, 'application/json'),
    (frontend_metadata(REVISION[:12]), 200, 'application/json'),
    (frontend_metadata(OTHER_REVISION), 200, 'application/json'),
    (frontend_metadata(mode='development'), 200, 'application/json'),
    ({**frontend_metadata(), 'detail': SENSITIVE_MARKER}, 503, 'application/json'),
    ('{"commit":"' + REVISION + '","commit":"' + REVISION + '",'
     '"mode":"production","branch":null}', 200, 'application/json'),
], ids=['old-spa-fallback', 'missing-commit', 'short-commit', 'different-commit',
        'non-production-build', 'http-failure', 'ambiguous-json'])
def test_public_frontend_requires_matching_full_production_revision(release_check, body, status, content_type):
    url = f'{BASE_URL}/build-info.json'
    release_check.responses[url] = Response(body, status=status, content_type=content_type)

    result = release_check.run()

    assert url in [request_origin_path(request) for request in release_check.http_requests]
    assert result.returncode != 0
    assert SENSITIVE_MARKER not in result.stdout + result.stderr


def test_stale_matching_public_build_does_not_verify_release(release_check):
    release_check.responses[f'{BASE_URL}/build-info.json'].headers['Age'] = '15'

    result = release_check.run()

    assert result.returncode != 0
    assert '/build-info.json' in result.stderr


def test_matching_build_does_not_substitute_for_public_readiness(release_check):
    url = f'{BASE_URL}/api/v2/health/ready'
    release_check.responses[url] = Response({'data': {'service': 'hms-api', 'status': 'starting'}})

    result = release_check.run()

    assert url in [request_origin_path(request) for request in release_check.http_requests]
    assert result.returncode != 0


@pytest.mark.parametrize('service', ['frontend', 'hms-api'])
def test_running_images_require_matching_oci_revisions(release_check, service):
    image = IMAGES[service]
    release_check.images[image] = image_document(image, revision=OTHER_REVISION)

    result = release_check.run()

    assert image in inspected_ids(release_check.docker_calls, 'image')
    assert result.returncode != 0
    assert service in result.stderr


@pytest.mark.parametrize('service', ['hms-api', 'hms-worker'])
def test_rust_services_cannot_run_different_image_ids(release_check, service):
    release_check.containers[CONTAINERS[service]]['Image'] = OTHER_IMAGE
    release_check.images[OTHER_IMAGE] = image_document(OTHER_IMAGE)

    result = release_check.run()

    assert result.returncode != 0
    assert 'different Rust images' in result.stderr


@pytest.mark.parametrize('service', ['hms-api', 'hms-worker'])
def test_matching_image_cannot_mask_an_independent_runtime_stamp(release_check, service):
    release_check.containers[CONTAINERS[service]]['BuildStamps'] = [f'HMS_BUILD_SHA={OTHER_REVISION}']

    result = release_check.run()

    assert result.returncode != 0
    assert service in result.stderr


@pytest.mark.parametrize('service', CONTAINERS)
def test_stopped_container_cannot_establish_release_identity(release_check, service):
    release_check.containers[CONTAINERS[service]] = container_document(service, running=False)

    result = release_check.run()

    assert result.returncode != 0
    assert service in result.stderr


@pytest.mark.parametrize('duplicate', [False, True], ids=['no-worker', 'multiple-workers'])
def test_exactly_one_required_container_must_be_present(release_check, duplicate):
    if duplicate:
        release_check.containers[OLD_WORKER] = container_document('hms-worker', container=OLD_WORKER,
                                                                  running=False)
    else:
        del release_check.containers[CONTAINERS['hms-worker']]

    result = release_check.run()

    assert result.returncode != 0
    assert 'hms-worker' in result.stderr


def test_compose_one_off_does_not_compete_for_a_runtime_service(release_check):
    one_off = container_document('hms-worker', container=OLD_WORKER, running=False)
    release_check.containers[OLD_WORKER] = {**one_off, 'Oneoff': 'True', 'BuildStamps': []}

    result = release_check.run()

    assert result.returncode == 0, result.stderr
    assert OLD_WORKER in inspected_ids(release_check.docker_calls, 'container')


def test_worker_restart_between_observations_invalidates_release_check(release_check):
    response = release_check.responses[f'{BASE_URL}/api/v2/health/ready']
    read = response.read

    def read_after_worker_restart(size):
        worker = release_check.containers[CONTAINERS['hms-worker']]
        worker['StartedAt'] = '2026-10-15T00:00:01.000000000Z'
        return read(size)

    response.read = read_after_worker_restart

    result = release_check.run()

    assert result.returncode != 0
    assert release_check.docker_calls.count(DOCKER_INVENTORY) == 2
    assert 'Application containers changed' in result.stderr


def test_docker_failure_hides_subprocess_output(release_check):
    release_check.docker_failures[DOCKER_INVENTORY] = subprocess.CalledProcessError(
        1, DOCKER_INVENTORY, output=SENSITIVE_MARKER.encode(), stderr=SENSITIVE_MARKER.encode(),
    )

    result = release_check.run()

    assert result.returncode != 0
    assert 'Docker inspection failed' in result.stderr
    assert SENSITIVE_MARKER not in result.stdout + result.stderr


def test_missing_image_revision_cannot_be_inferred_from_other_services(release_check):
    frontend_image = IMAGES['frontend']
    release_check.images[frontend_image] = image_document(frontend_image, revision=None)

    result = release_check.run()

    assert frontend_image in inspected_ids(release_check.docker_calls, 'image')
    assert result.returncode != 0
    assert 'frontend' in result.stderr


def test_short_expected_revision_is_rejected_before_probing(release_check):
    result = release_check.run(revision=REVISION[:12])

    assert result.returncode != 0
    assert release_check.http_requests == []
    assert release_check.docker_calls == []
