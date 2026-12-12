#!/usr/bin/env bash
# Runs the migration and the security tests on a throw-away local PostgreSQL (needs server binaries, e.g. postgresql-16).
# Usage: bash supabase/tests/run.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$(ls -d /usr/lib/postgresql/*/bin | tail -1)"
dir="$(mktemp -d)"; chmod 755 "$dir"
cp "$here"/../migrations/0001_init.sql "$here"/00_supabase_stubs.sql "$here"/10_security.sql "$dir"/
chown -R postgres "$dir"
trap 'runuser -u postgres -- "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"' EXIT
runuser -u postgres -- "$bin/initdb" -D "$dir/data" -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
runuser -u postgres -- "$bin/pg_ctl" -D "$dir/data" -o "-p 54329 -k $dir" -l "$dir/log" -w start >/dev/null
psql_() { runuser -u postgres -- psql -h "$dir" -p 54329 -d postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql_ -f "$dir/00_supabase_stubs.sql"
psql_ -f "$dir/0001_init.sql"
psql_ -f "$dir/10_security.sql"
