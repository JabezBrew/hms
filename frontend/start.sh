#!/bin/sh
set -eu

case "${PORT:-80}" in *[!0-9]*) exit 1 ;; esac
sed "s/PORT_PLACEHOLDER/${PORT:-80}/g" /etc/nginx/nginx.conf.template > /etc/nginx/conf.d/default.conf

export API_BASE_URL="${API_BASE_URL:-/api}" HMS_API_MODE="${HMS_API_MODE:-rust-v2}"
export V2_API_BASE_URL="${V2_API_BASE_URL:-/api/v2}" MULTI_FACILITY_MODE="${MULTI_FACILITY_MODE:-false}"
export RUM_ENABLED="${RUM_ENABLED:-false}"

root=/usr/share/nginx/html
# Interpolate only placeholders in the trusted template. Concatenation avoids
# interpreting environment values as awk replacements or shell commands.
LC_ALL=C awk '
  BEGIN {
    for (i = 1; i < 128; i++) {
      c = sprintf("%c", i)
      if (i < 32 || index("\"\\<>&\047", c)) escape[c] = sprintf("\\u%04x", i)
    }
  }
  match($0, /\$[A-Z_0-9]+/) {
    value = ENVIRON[substr($0, RSTART + 1, RLENGTH - 1)]
    encoded = ""
    for (i = 1; i <= length(value); i++) {
      c = substr(value, i, 1)
      encoded = encoded ((c in escape) ? escape[c] : c)
    }
    $0 = substr($0, 1, RSTART - 1) encoded substr($0, RSTART + RLENGTH)
  }
  { print }
' /etc/nginx/runtime-config.js.template > "$root/runtime-config.js"

awk '
  NR == FNR { script = script $0 "\n"; next }
  /<!--__HMS_RUNTIME_CONFIG__-->/ {
    if ($0 !~ /^[[:space:]]*<!--__HMS_RUNTIME_CONFIG__-->[[:space:]]*$/) exit 1
    count++
    print "<script id=\"hms-runtime-config\">" script "</script>"
    next
  }
  { print }
  END { if (count != 1) exit 1 }
' "$root/runtime-config.js" /etc/nginx/index.html.template > "$root/index.html"

exec nginx -g "daemon off;"
