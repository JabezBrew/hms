#!/usr/bin/env python3
"""Observe a GCP staging archive release from its app VM without deploying."""

from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


SERVICES = {"hms-api": "rust", "hms-worker": "rust", "frontend": "frontend"}
REVISION = re.compile(r"[0-9a-f]{40}")
CONTAINER_ID = re.compile(r"[0-9a-f]{64}")
IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
MAX_METADATA_BYTES = 16_384
COMMAND_TIMEOUT = 15

CONTAINER_FORMAT = (
    '{"Id":{{json .Id}},"Image":{{json .Image}},'
    '"Project":{{json (index .Config.Labels "com.docker.compose.project")}},'
    '"Service":{{json (index .Config.Labels "com.docker.compose.service")}},'
    '"Oneoff":{{json (index .Config.Labels "com.docker.compose.oneoff")}},'
    '"Status":{{json .State.Status}},"Running":{{json .State.Running}},'
    '"Health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
    '"StartedAt":{{json .State.StartedAt}},"BuildStamps":['
    '{{- $separator := "" -}}{{- range .Config.Env -}}'
    '{{- if eq (index (split . "=") 0) "HMS_BUILD_SHA" -}}'
    '{{- $separator -}}{{- json . -}}{{- $separator = "," -}}'
    '{{- end -}}{{- end -}}]}'
)
IMAGE_FORMAT = (
    '{"Id":{{json .Id}},'
    '"Revision":{{json (index .Config.Labels "org.opencontainers.image.revision")}},'
    '"Component":{{json (index .Config.Labels "systems.thehms.component")}}}'
)


class VerificationError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise VerificationError(message)


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Ambiguous JSON object")
    return result


def invalid_number(_value):
    raise ValueError("Invalid JSON number")


def json_object(raw, message):
    try:
        result = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields, parse_constant=invalid_number)
    except (ValueError, RecursionError):
        raise VerificationError(message) from None
    require(isinstance(result, dict), message)
    return result


def docker(command):
    try:
        result = subprocess.run(
            ["docker", *command], stdin=subprocess.DEVNULL, capture_output=True,
            check=True, timeout=COMMAND_TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError):
        raise VerificationError("Docker inspection failed. Check local daemon access.") from None
    return result.stdout


def docker_host():
    require(not (os.environ.get("DOCKER_HOST") or os.environ.get("DOCKER_CONTEXT")),
            "Docker endpoint overrides are not supported. Use the app VM's local daemon.")
    endpoints = json_object(docker(["context", "inspect", "--format", "{{json .Endpoints}}"]),
                            "Docker context metadata is invalid.")
    connection = endpoints.get("docker")
    host = connection.get("Host") if isinstance(connection, dict) else None
    require(isinstance(host, str) and re.fullmatch(r"unix:///[A-Za-z0-9_./-]+", host),
            "The active Docker context must use a local Unix socket.")
    return ["--host", host]


def indexed_inspection(host, kind, output_format, identifiers):
    data = docker([*host, kind, "inspect", "--format", output_format, *identifiers])
    message = f"Docker {kind} inspection returned incomplete or invalid metadata."
    records = {}
    for line in data.splitlines():
        record = json_object(line, message)
        identifier = record.get("Id")
        require(isinstance(identifier, str) and identifier in identifiers and identifier not in records, message)
        records[identifier] = record
    require(len(records) == len(identifiers), message)
    return records


def observe_runtime(host, project, revision):
    raw = docker([*host, "ps", "--all", "--quiet", "--no-trunc", "--filter",
                  f"label=com.docker.compose.project={project}"])
    try:
        identifiers = raw.decode("ascii").splitlines()
    except UnicodeError:
        raise VerificationError("The local Docker container inventory is invalid.") from None
    require(0 < len(identifiers) <= 128 and len(identifiers) == len(set(identifiers))
            and all(CONTAINER_ID.fullmatch(identifier) for identifier in identifiers),
            "The local Docker container inventory is empty or invalid.")
    containers = indexed_inspection(host, "container", CONTAINER_FORMAT, identifiers)
    selected = {}
    for container in containers.values():
        service = container.get("Service")
        if container.get("Project") != project or not isinstance(service, str) or service not in SERVICES:
            continue
        if container.get("Oneoff") == "True":
            continue
        require(container.get("Oneoff") == "False" and service not in selected,
                f"Expected exactly one Compose service container for {service}.")
        selected[service] = container

    runtime = {}
    for service, component in SERVICES.items():
        require(service in selected, f"Required Compose service {service} is missing.")
        container = selected[service]
        require(container.get("Running") is True and container.get("Status") == "running"
                and container.get("Health") == "healthy", f"{service} is not running and healthy.")
        image, started = container.get("Image"), container.get("StartedAt")
        require(isinstance(image, str) and IMAGE_ID.fullmatch(image) and isinstance(started, str) and started,
                f"{service} does not have valid running-container identity metadata.")
        if component == "rust":
            require(container.get("BuildStamps") == [f"HMS_BUILD_SHA={revision}"],
                    f"{service} has an absent, ambiguous or different configured runtime revision.")
        runtime[service] = (container["Id"], image, started)
    require(runtime["hms-api"][1] == runtime["hms-worker"][1],
            "The API and worker are using different Rust images.")
    return runtime


def verify_images(host, runtime, revision):
    identifiers = sorted({facts[1] for facts in runtime.values()})
    images = indexed_inspection(host, "image", IMAGE_FORMAT, identifiers)
    for service, component in SERVICES.items():
        image = images[runtime[service][1]]
        require(image.get("Revision") == revision and image.get("Component") == component,
                f"{service} is using an image with an absent or different revision or component.")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def open_http(request):
    return build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=COMMAND_TIMEOUT)


def http_document(origin, path):
    url = f"{origin}{path}?hms_verify={secrets.token_hex(16)}"
    request = Request(url, headers={"Accept": "application/json", "Cache-Control": "no-cache, no-store",
                                    "Pragma": "no-cache"})
    message = f"{path} did not return a fresh HTTPS 200 JSON response."
    try:
        with open_http(request) as response:
            ages = response.headers.get_all("Age", [])
            require(response.status == 200 and response.geturl() == url
                    and len(response.headers.get_all("Content-Type", [])) == 1
                    and response.headers.get_content_type() == "application/json"
                    and (not ages or len(ages) == 1 and re.fullmatch(r"0+", ages[0])), message)
            body = response.read(MAX_METADATA_BYTES + 1)
    except HTTPError as error:
        error.close()
        raise VerificationError(message) from None
    except (URLError, OSError, http.client.HTTPException):
        raise VerificationError(message) from None
    require(len(body) <= MAX_METADATA_BYTES, message)
    return json_object(body, message)


def verify_public(origin, revision):
    build = http_document(origin, "/build-info.json")
    require(build.get("commit") == revision and build.get("mode") == "production"
            and "branch" in build and build["branch"] is None,
            "Public frontend metadata does not match the requested archive revision.")

    response = http_document(origin, "/api/v2/health/ready")
    ready = response.get("data")
    message = "Public API did not report ready PostgreSQL and Redis dependencies."
    require(isinstance(ready, dict) and ready.get("service") == "hms-api"
            and ready.get("status") == "ready" and isinstance(ready.get("dependencies"), list), message)
    names = set()
    for dependency in ready["dependencies"]:
        require(isinstance(dependency, dict) and isinstance(dependency.get("name"), str)
                and dependency["name"] not in names and dependency.get("ready") is True, message)
        names.add(dependency["name"])
    require({"postgres", "redis"} <= names, message)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True, help="Expected full deployed Git commit")
    parser.add_argument("--compose-project", required=True, help="Effective Compose project on the app VM")
    parser.add_argument("--base-url", required=True, help="Public HTTPS staging origin")
    args = parser.parse_args(argv)
    if not REVISION.fullmatch(args.revision):
        parser.error("--revision must be a full lowercase Git commit SHA.")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,127}", args.compose_project):
        parser.error("--compose-project must be a valid Compose project name.")
    if not re.fullmatch(r"https://[A-Za-z0-9][A-Za-z0-9.-]*(?::[0-9]{1,5})?/?", args.base_url):
        parser.error("--base-url must be an HTTPS origin without credentials, path, query or fragment.")
    try:
        port = urlsplit(args.base_url).port
        if port == 0:
            raise ValueError
    except ValueError:
        parser.error("--base-url has an invalid HTTPS port.")

    try:
        host = docker_host()
        runtime = observe_runtime(host, args.compose_project, args.revision)
        verify_images(host, runtime, args.revision)
        verify_public(args.base_url.rstrip("/"), args.revision)
        require(runtime == observe_runtime(host, args.compose_project, args.revision),
                "Application containers changed during verification. Repeat after deployment settles.")
    except VerificationError as error:
        print(f"Release verification failed. {error}", file=sys.stderr)
        return 1

    print(f"Release revision {args.revision} matched the running application images and public frontend.")
    for service in SERVICES:
        print(f"{service} image {runtime[service][1]}")
    print("Public API reported ready.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
