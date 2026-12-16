#!/bin/sh
# Shared by the deployment preflight and the pinned PgBouncer entrypoint.
# Never log a resolved DSN, database name or rejected value.
set -eu
export LC_ALL=C

refuse() {
    printf '%s\n' "$1" >&2
    exit 1
}

positive_integer() {
    case "$1" in
        ''|0*|*[!0-9]*) refuse 'Database limits require positive decimal integers.' ;;
    esac
    [ "${#1}" -le 10 ] && [ "$1" -le "$2" ] ||
        refuse 'Database limit exceeds the supported range.'
}

# DB_NAME is also the worker alias. Validate before constructing either
# PgBouncer settings or SQL. A second alias must never mask the worker pool.
case "$POSTGRESQL_DATABASE" in
    ''|-*|*[!a-zA-Z0-9_-]*)
        refuse 'Choose a supported non-reserved local database name.' ;;
esac
case "$(printf '%s' "$POSTGRESQL_DATABASE" | tr 'A-Z' 'a-z')" in
    hms_clinical|hms_background|hms_auth|pgbouncer)
        refuse 'Choose a supported non-reserved local database name.' ;;
esac
[ "${#POSTGRESQL_DATABASE}" -le 63 ] && [ "$PGBOUNCER_DATABASE" = "$POSTGRESQL_DATABASE" ] ||
    refuse 'Database and worker pool settings do not match.'

clinical=$HMS_DATABASE_MAX_CONNECTIONS
background=$HMS_BACKGROUND_DATABASE_MAX_CONNECTIONS
worker=$HMS_WORKER_DATABASE_MAX_CONNECTIONS
for value in "$clinical" "$background" "$worker" "$PGBOUNCER_DEFAULT_POOL_SIZE"; do
    positive_integer "$value" 52
done
if [ "$PGBOUNCER_RESERVE_POOL_SIZE" != 0 ]; then
    positive_integer "$PGBOUNCER_RESERVE_POOL_SIZE" 52
fi
positive_integer "$PGBOUNCER_MAX_CLIENT_CONN" 2147483647
positive_integer "$PGBOUNCER_MAX_PREPARED_STATEMENTS" 2147483647
positive_integer "$HMS_DATABASE_STATEMENT_TIMEOUT_MS" 2147483647
positive_integer "$HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS" 2147483647

# Match auth_pool_max_connections in hms-api. Keep eight of PostgreSQL's
# 60 sessions outside the proxy and allow API startup and the health probe
# to overlap a running worker on the default route.
auth=$((clinical / 2))
if [ "$auth" -lt 2 ]; then auth=2; fi
if [ "$auth" -gt 8 ]; then auth=8; fi
if [ "$auth" -gt "$clinical" ]; then auth=$clinical; fi
api=$((clinical + auth + background))
[ "$((api + PGBOUNCER_DEFAULT_POOL_SIZE + PGBOUNCER_RESERVE_POOL_SIZE))" -le 52 ] ||
    refuse 'PgBouncer server pools exceed the PostgreSQL connection budget.'
[ "$PGBOUNCER_DEFAULT_POOL_SIZE" -ge "$((worker + 2))" ] &&
    [ "$PGBOUNCER_MAX_CLIENT_CONN" -ge "$((api + worker + 2))" ] ||
    refuse 'PgBouncer cannot accommodate all application connections, startup and its health check.'

if [ "${1:-}" = --check ]; then exit 0; fi

# Each alias gets its own physical backends. Never issue a session SET
# through a transaction-pooled client. Force zero inherited reserve and a
# per-alias cap across users even if more logins are added in the future.
alias_dsn() {
    printf "%s=host=db port=5432 dbname=%s pool_size=%s reserve_pool_size=0 max_db_connections=%s connect_query='SET client_connection_check_interval=100; SET statement_timeout=%s'" \
        "$1" "$POSTGRESQL_DATABASE" "$2" "$2" "$3"
}
PGBOUNCER_DSN_0=$(alias_dsn hms_clinical "$clinical" "$HMS_DATABASE_STATEMENT_TIMEOUT_MS")
PGBOUNCER_DSN_1=$(alias_dsn hms_background "$background" "$HMS_BACKGROUND_DATABASE_STATEMENT_TIMEOUT_MS")
PGBOUNCER_DSN_2=$(alias_dsn hms_auth "$auth" "$HMS_DATABASE_STATEMENT_TIMEOUT_MS")
export PGBOUNCER_DSN_0 PGBOUNCER_DSN_1 PGBOUNCER_DSN_2
exec /opt/bitnami/scripts/pgbouncer/entrypoint.sh /opt/bitnami/scripts/pgbouncer/run.sh
