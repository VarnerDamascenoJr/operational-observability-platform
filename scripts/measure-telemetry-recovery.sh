#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")/.."
work_dir=$(mktemp -d)
project="oop-measure-$(basename "$work_dir" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9' | tail -c 12)"
read -r OUTAGE_OTLP_PORT OUTAGE_HEALTH_PORT < <(node --input-type=module -e '
  import { createServer } from "node:net";
  const servers = [createServer(), createServer()];
  await Promise.all(servers.map(server => new Promise(resolve => server.listen(0, "127.0.0.1", resolve))));
  console.log(servers.map(server => server.address().port).join(" "));
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
')
export OUTAGE_OTLP_PORT OUTAGE_HEALTH_PORT
compose=(docker compose -p "$project" -f tests/integration/collector-outage.compose.yml -f tests/integration/telemetry-measurement.compose.yml)
server_pid=''
cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    echo 'Telemetry measurement failed; isolated service and API logs follow.' >&2
    "${compose[@]}" logs --no-color >&2 || true
    [[ ! -f "$work_dir/api.log" ]] || cat "$work_dir/api.log" >&2
  fi
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work_dir"
  exit "$result"
}
trap cleanup EXIT

npm run build >/dev/null
"${compose[@]}" up -d --wait
collector_address=$("${compose[@]}" port otel-collector 4318)
health_address=$("${compose[@]}" port otel-collector 13133)
tempo_address=$("${compose[@]}" port tempo 3200)
loki_address=$("${compose[@]}" port loki 3100)
prometheus_address=$("${compose[@]}" port prometheus 9090)
TEST_OTLP_ENDPOINT="http://$collector_address" TEST_ADDRESS_FILE="$work_dir/address" \
  NODE_ENV=production node tests/integration/collector-outage-server.mjs >"$work_dir/api.log" 2>&1 &
server_pid=$!
for _ in $(seq 1 30); do
  [[ ! -s "$work_dir/address" ]] || break
  kill -0 "$server_pid" 2>/dev/null || { echo 'Test API exited during startup.' >&2; exit 1; }
  sleep 1
done
[[ -s "$work_dir/address" ]] || { echo 'Test API did not start.' >&2; exit 1; }
export MEASUREMENT_API_URL="$(cat "$work_dir/address")"
export MEASUREMENT_OTLP_URL="http://$collector_address"
export MEASUREMENT_HEALTH_URL="http://$health_address/"
export MEASUREMENT_TEMPO_URL="http://$tempo_address"
export MEASUREMENT_LOKI_URL="http://$loki_address"
export MEASUREMENT_PROMETHEUS_URL="http://$prometheus_address"
export MEASUREMENT_PROJECT="$project"
export MEASUREMENT_OUTPUT="${MEASUREMENT_OUTPUT:-.local/telemetry-recovery.json}"
node scripts/measure-telemetry-recovery.mjs
