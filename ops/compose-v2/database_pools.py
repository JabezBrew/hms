"""Check the rendered local PostgreSQL model without emitting private settings."""
from pathlib import Path
import re
import subprocess


def validate_database_pools(services):
    """Run the same capacity guard used by the pinned proxy, before startup."""
    api = services["hms-api"]["environment"]
    worker = services["hms-worker"]["environment"]
    proxy = services["pgbouncer"]
    values = proxy["environment"]
    database = services["db"]
    settings = (
        "HMS_DATABASE_MAX_CONNECTIONS", "HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS",
        "HMS_DATABASE_STATEMENT_TIMEOUT_MS", "HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS",
    )
    worker_limit = "HMS_WORKER_DATABASE_MAX_CONNECTIONS"
    guard = Path(__file__).resolve().with_name("pgbouncer-pools.sh")
    target = "/opt/hms/pgbouncer-pools.sh"
    mounts = [mount for mount in proxy.get("volumes", []) if mount.get("target") == target]
    db = database["environment"]
    pooled = f'postgres://{db["POSTGRES_USER"]}:{db["POSTGRES_PASSWORD"]}@pgbouncer:6432/{db["POSTGRES_DB"]}'

    def uses_local_proxy(service):
        url, _, query = service["HMS_DATABASE_URL"].partition("?")
        return url == pooled and (not query or re.fullmatch(r"statement-cache-capacity=[0-9]+", query))

    # PostgreSQL accepts repeated options and uses the last occurrence.
    limits = [part for part in database["command"]
              if re.search(r"max[-_]connections", part, re.I) or part.startswith("-N")]
    if (api["HMS_DATABASE_POOL_MODE"] != "transaction"
            or values["PGBOUNCER_POOL_MODE"] != "transaction"
            or any(api[key] != values[key] for key in settings)
            or worker[worker_limit] != values[worker_limit]
            or not all(uses_local_proxy(service) for service in (api, worker))
            or values["POSTGRESQL_HOST"] != "db" or values["POSTGRESQL_PORT"] != "5432"
            or values["POSTGRESQL_DATABASE"] != db["POSTGRES_DB"]
            or limits != ["max_connections=60"]
            or proxy.get("entrypoint") != ["/bin/sh", target]
            or len(mounts) != 1 or mounts[0]["type"] != "bind"
            or mounts[0]["source"] != str(guard) or mounts[0].get("read_only") is not True):
        raise ValueError("Unexpected transaction pool configuration.")
    # Pass only the fields consumed by the guard. Never forward a service's
    # credentials or permit the rendered model to set the shell environment.
    keys = (*settings, worker_limit, "POSTGRESQL_DATABASE", "PGBOUNCER_DATABASE",
            "PGBOUNCER_DEFAULT_POOL_SIZE", "PGBOUNCER_RESERVE_POOL_SIZE",
            "PGBOUNCER_MAX_CLIENT_CONN", "PGBOUNCER_MAX_PREPARED_STATEMENTS")
    result = subprocess.run(["/bin/sh", str(guard), "--check"],
                            env={key: values[key] for key in keys}, capture_output=True)
    if result.returncode:
        raise ValueError("Invalid transaction pool settings or connection budget.")
