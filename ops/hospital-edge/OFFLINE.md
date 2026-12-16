# Offline image transfer

Build once per target architecture on a trusted, connected machine. Use a
native ARM64 builder for ARM64 and a native x86_64 builder for amd64. The
hospital host only verifies and imports the images. Keep the approved bundle,
the matching source tree and the private site configuration on local storage
for restarts. The host needs the [site prerequisites](README.md#prepare-the-site)
in place before disconnecting.

## Prepare the release

Use a clean checkout of the reviewed commit. The builder needs Git, Python
3.10+, Docker Buildx with a local Docker-driver builder, and a Linux Docker
engine. Use a Docker client and daemon with API 1.48+ on both machines for
[platform-specific export](https://docs.docker.com/reference/cli/docker/image/save/#save-a-specific-platform---platform)
and [import](https://docs.docker.com/reference/cli/docker/image/load/#load-a-specific-platform---platform).
The builder must export a single native manifest per image. Unset Docker
endpoint and builder overrides. Allow at least 24 GiB for the build plus
16 GiB reserve. Check the Docker storage filesystem separately.

On the **builder only**, review and approve upstream publisher provenance,
versions and native image digests for the infrastructure below. Stage those
images in the selected local engine. The example tags are mutable. Verify
them against the approved digests after obtaining them and keep the builder
exclusive during packing. Review the application Dockerfiles and their
upstream dependencies as part of release approval. The bundle checksum
protects the transfer. It cannot establish the authenticity or safety of the
builder or its inputs.

```bash
docker pull postgres:16-alpine
docker pull bitnamilegacy/pgbouncer:1.24.1-debian-12-r10
docker pull caddy:2-alpine
# Only when explicitly enabling redis-scale
# docker pull redis:7-alpine
```

Set `edge_output` to a **new** directory outside the checkout under an existing
real directory. Run from the release root. Add `--redis` only when the site
will select Redis during initialization.

```bash
python3 ops/hospital-edge/offline.py pack --output "${edge_output:?}"
```

Packing excludes untracked files and builds the Rust and frontend images from
an exact Git archive. It validates application revision and runtime schema
labels, native architecture, transport tags and image layer digests. Keep the
three printed values `edge_revision`, `edge_manifest_sha256` and
`edge_source_sha256` in the independently approved release record.

## Import on the Linux node

Copy the complete bundle containing `manifest.json`, `source.tar.gz` and
`images.tar.gz` over trusted media into an operator-owned private directory
outside the release tree. Use mode 0700 for the directory and 0600 for its
files. Do not transfer a private environment, credentials or patient data.
Set `edge_bundle` to its real absolute path and `edge_release` to a new
absolute release directory under a private parent. Set the three release
values above from the independent approval record. Never source a file from
the media to set them.

Use a private Bash session. Stop on any failure. Authenticate the source
archive **before** unpacking or invoking its code. The private directory
keeps the source isolated while tar preserves the reviewed file modes.

```bash
set -euo pipefail
umask 077
test "$(sha256sum -- "${edge_bundle:?}/manifest.json" | cut -d' ' -f1)" = "${edge_manifest_sha256:?}"
test "$(sha256sum -- "$edge_bundle/source.tar.gz" | cut -d' ' -f1)" = "${edge_source_sha256:?}"
mkdir -m 0700 -- "${edge_release:?}"
tar --extract --gzip --no-same-owner --same-permissions \
  --file "$edge_bundle/source.tar.gz" --directory "$edge_release"
cd "$edge_release"
```

For a containerd image store, export `HMS_CONTAINERD_ROOT` as the reviewed
absolute containerd data directory on this host before loading. Check space
for the transfer, Docker data, database growth, migration and backup separately.
The image admission check reserves at least 10 GiB on the image filesystem and
rejects projected usage of 85% or more. Keep prior approved images and
recovery material.

```bash
python3 ops/deploy-lease.py -- python3 ops/hospital-edge/offline.py load \
  --bundle "$edge_bundle" --sha256 "$edge_manifest_sha256"
```

The loader checks the authenticated manifest, both archives, release tree,
engine platform and image contents before import. It uses revision-specific
`hms-edge-*` tags and verifies local image IDs afterwards. It does not start
services. A failed import may have stored images. Keep the site isolated,
review the cause and repeat verification before proceeding. A regular start
rechecks the approved source and local image identities and pins each service
by ID. No build, registry access or implicit pull occurs on that path.

Continue with [site configuration and bootstrap](README.md#stage-a-release-and-configure-the-host).
