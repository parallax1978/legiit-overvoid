#!/usr/bin/env bash
# Local Postgres 16 for tests and the simulation. Never used in production.
# Usage: scripts/local-pg.sh start|stop|status|url
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="${OVERVOID_PGDATA:-$ROOT/.pg/data}"
PORT="${OVERVOID_PGPORT:-54329}"
BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
RUNAS=""
if [ "$(id -u)" = "0" ]; then RUNAS="postgres"; fi
run() { if [ -n "$RUNAS" ]; then su "$RUNAS" -s /bin/bash -c "$*"; else bash -c "$*"; fi; }
case "${1:-status}" in
  start)
    mkdir -p "$DATA"; [ -n "$RUNAS" ] && chown -R postgres "$ROOT/.pg"
    if [ ! -f "$DATA/PG_VERSION" ]; then run "$BIN/initdb -D '$DATA' -U postgres --auth=trust >/dev/null"; fi
    run "$BIN/pg_ctl -D '$DATA' -o '-p $PORT -k /tmp -c listen_addresses=127.0.0.1 -c max_connections=200 -c fsync=off -c synchronous_commit=off' -l '$DATA/../pg.log' -w start >/dev/null" || true
    run "$BIN/pg_isready -h 127.0.0.1 -p $PORT" ;;
  stop) run "$BIN/pg_ctl -D '$DATA' -m fast stop" ;;
  status) run "$BIN/pg_isready -h 127.0.0.1 -p $PORT" ;;
  url) echo "postgres://postgres@127.0.0.1:$PORT/postgres" ;;
  *) echo "usage: $0 start|stop|status|url"; exit 2 ;;
esac
