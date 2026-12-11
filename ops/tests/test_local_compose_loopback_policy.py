"""Local data-service publications must stay on loopback; no Docker process."""
from ipaddress import ip_address
from pathlib import Path

import pytest
import yaml


ROOT = Path(__file__).resolve().parents[2]


def publication_fields(publication):
    """Inspect source syntax only, without resolving env or invoking Compose."""
    if isinstance(publication, str):
        endpoint, separator, protocol = publication.partition('/')
        host, published, target = endpoint.rsplit(':', 2)
        if host.startswith('[') and host.endswith(']'):
            host = host[1:-1]
        return host, int(published), int(target), protocol if separator else 'tcp'
    assert isinstance(publication, dict), 'Expected an explicit port publication'
    host = publication.get('host_ip')
    published, target = publication.get('published'), publication.get('target')
    assert isinstance(host, str) and host, 'A host address must be explicit'
    assert not isinstance(published, bool) and not isinstance(target, bool)
    return host, int(published), int(target), publication.get('protocol', 'tcp')


@pytest.mark.parametrize(('service_name', 'port'), [('postgres', 5432), ('redis', 6379)])
def test_local_data_services_publish_only_on_loopback(service_name, port):
    source = yaml.safe_load((ROOT / 'compose.yml').read_text(encoding='utf-8'))
    service = source['services'][service_name]
    assert service.get('network_mode') != 'host', 'Host networking bypasses the publication boundary'
    publications = service.get('ports')
    assert isinstance(publications, list) and publications, 'The local test port must be explicitly published'
    for publication in publications:
        host, published, target, protocol = publication_fields(publication)
        assert ip_address(host).is_loopback, 'Data-service ports must not bind all interfaces or a LAN address'
        assert protocol == 'tcp'
        assert published == target == port
