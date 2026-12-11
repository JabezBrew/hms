"""Check revision handoff without containers, credentials, or a cloud target."""

import subprocess
import tarfile

import pytest

from test_schema_compatibility_deploy import executable, install_fixture


@pytest.mark.parametrize('matching', [True, False])
def test_archive_stamp_requires_matching_full_packaged_revision(tmp_path, matching):
    live, archive, installer, env = install_fixture(tmp_path)
    candidate = tmp_path / 'candidate'
    executable(candidate / 'deploy', '''#!/bin/sh
printf '%s\n%s\n' "$HMS_BUILD_SHA" "$HMS_ARCHIVE_BUILD_COMMIT" > verified-revision
''')
    revision = 'a' * 40
    archive_commit = revision if matching else 'b' * 40
    with tarfile.open(archive, 'w:gz', format=tarfile.PAX_FORMAT, pax_headers={'comment': archive_commit}) as bundle:
        for item in candidate.iterdir():
            bundle.add(item, arcname=item.name)

    result = subprocess.run([str(installer), str(archive), revision, str(live)],
                            env=env, text=True, capture_output=True, timeout=20)
    if matching:
        assert result.returncode == 0, result.stderr
        assert (live / 'verified-revision').read_text().splitlines() == [revision, revision]
    else:
        assert result.returncode != 0
        assert 'Archive Git revision does not match the requested release.' in result.stderr
        assert (live / 'identity.txt').read_text() == 'old'
        assert not list(tmp_path.glob('hms.pre-deploy-*'))
