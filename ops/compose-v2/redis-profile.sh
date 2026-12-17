# Sourced after the deployment lease and, for a prebuilt release, source
# verification. The private address is the single selector for local Redis.
if ! awk '
    BEGIN { for (key in ENVIRON) if (key ~ /^REDIS_SCALE_POSTGRES_/) exit 1 }
    /^[[:space:]]*(export[[:space:]]+)?REDIS_SCALE_POSTGRES_/ { exit 1 }
  ' "$ENV_FILE"; then
  printf 'Reserved Redis resource settings must come from the kit defaults.\n' >&2
  exit 1
fi
redis_addr="$(env_value HMS_REDIS_ADDR)"
if [ "${HMS_REDIS_ADDR-$redis_addr}" != "$redis_addr" ]; then
  printf 'Shell HMS_REDIS_ADDR conflicts with the private deployment settings.\n' >&2
  exit 1
fi
redis_bundled=false
redis_defaults=""
redis_kit="$ROOT_DIR/ops/compose-v2"
for compose_file in $COMPOSE_FILES; do
  case "$compose_file" in
    */ops/free-testing/compose.yml|ops/free-testing/compose.yml)
      redis_kit="$ROOT_DIR/ops/free-testing"
      case "$redis_addr" in
        ''|redis:6379) ;;
        *) printf 'Unexpected Redis selector for free-testing.\n' >&2; exit 1 ;;
      esac
      ;;
  esac
done
if [ "$redis_addr" = redis:6379 ]; then
  redis_bundled=true
  redis_defaults="$redis_kit/redis-scale.defaults"
fi

# Compose applies the private env last, preserving explicit resource limits.
hms_compose() {
  if [ -n "$redis_defaults" ]; then
    set -- --profile redis-scale "$@"
  fi
  if [ -n "${HMS_PREBUILT_BUNDLE:-}" ] && [ "${HMS_PREBUILT_TUNNEL:-false}" = true ]; then
    set -- --profile tunnel "$@"
  fi
  compose_args=""
  for compose_file in $COMPOSE_FILES; do
    compose_args="$compose_args -f $compose_file"
  done
  # COMPOSE_FILES is the kit's space-separated list of Compose files.
  # shellcheck disable=SC2086
  set -- --env-file "$ENV_FILE" $compose_args "$@"
  if [ -n "$redis_defaults" ]; then
    set -- --env-file "$redis_defaults" "$@"
  fi
  docker compose "$@"
}

# Never print the resolved model. Check overrides and implicit Compose
# profiles before changing any service, including on the restore path.
hms_validate_service_model() {
  HMS_EXPECTED_REDIS_ADDR="$redis_addr" python3 -c '
import json, os, sys
try:
    model = json.load(sys.stdin)
    services = model["services"]
    # Catch renamed overlays and project overrides even on a fresh host.
    if not sys.argv[3] and (
        model.get("name") == "hms-free-test"
        or "HMS_TUNNEL_PROXY_IPV4" in services.get("caddy", {}).get("environment", {})
    ):
        sys.exit("Oracle requires a verified prebuilt bundle.")
    if ("redis" in services) != (sys.argv[1] == "true"):
        raise ValueError
    for name in ("hms-api", "hms-worker", "hms-migrator"):
        addr = services[name].get("environment", {}).get("HMS_REDIS_ADDR", "")
        if addr != os.environ["HMS_EXPECTED_REDIS_ADDR"]:
            raise ValueError
except (ValueError, KeyError, TypeError, AttributeError):
    sys.exit("Redis service or address differs from the private deployment settings.")
try:
    if "pgbouncer" in services:
        import runpy
        runpy.run_path(sys.argv[2])["validate_database_pools"](services)
    elif services["hms-api"].get("environment", {}).get("HMS_DATABASE_POOL_MODE", "direct") != "direct":
        raise ValueError
except (ValueError, KeyError, TypeError, AttributeError, OSError):
    sys.exit("Check the API pool mode, connection budgets and timeout settings before deployment.")
' "$redis_bundled" "$ROOT_DIR/ops/compose-v2/database_pools.py" "${HMS_PREBUILT_BUNDLE:+prebuilt}"
}

# Capture the exit code separately. POSIX pipelines otherwise ignore a
# renderer that exits unsuccessfully after emitting a complete model.
hms_check_redis_profile() (
  resolved_model="$(hms_compose config --format json)" || exit 1
  printf '%s' "$resolved_model" | hms_validate_service_model
)
