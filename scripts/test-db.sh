#!/usr/bin/env bash
# Start/stop a throwaway local Postgres for the database tests (no Docker needed).
#   bash scripts/test-db.sh start   → prints the TEST_DATABASE_URL to export
#   bash scripts/test-db.sh stop
set -euo pipefail

PORT="${TEST_DB_PORT:-54329}"
DATA_DIR="${TEST_DB_DIR:-/tmp/asr-test-pgdata}"
PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"

run() {
  # Postgres refuses to run as root; drop to the postgres user when needed.
  if [ "$(id -u)" = "0" ]; then runuser -u postgres -- "$@"; else "$@"; fi
}

case "${1:-}" in
  start)
    if [ ! -d "$DATA_DIR" ]; then
      mkdir -p "$DATA_DIR"
      [ "$(id -u)" = "0" ] && chown postgres:postgres "$DATA_DIR"
      # Sorts like production and CI (en_US: "lead" before "Old"), also where the system has no en_US locale.
      run "$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --auth=trust --encoding=UTF8 --locale=C.UTF-8 --locale-provider=icu --icu-locale=en-US >/dev/null
    fi
    run "$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-p $PORT -k /tmp" -l "$DATA_DIR/server.log" -w start >/dev/null
    echo "export TEST_DATABASE_URL=postgres://postgres@localhost:$PORT/postgres"
    ;;
  stop)
    run "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m fast -w stop >/dev/null && echo "stopped"
    ;;
  *)
    echo "usage: $0 start|stop" >&2
    exit 1
    ;;
esac
