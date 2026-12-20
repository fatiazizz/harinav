#!/usr/bin/env bash
# Creates the HariNav databases and roles. Safe to run more than once.
#
#   harinav_migrator  owns the databases and tables (used only by migrations)
#   harinav_app       the app's least-privilege role: SELECT/INSERT/UPDATE/DELETE only
#
# Uses a PostgreSQL superuser connection (locally: your macOS user, which
# Homebrew makes the superuser). Override with PGUSER/PGPASSWORD/PGHOST if needed.
# It never drops or changes other databases or roles.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -f "$ROOT/server/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/server/.env"
  set +a
fi

: "${DB_HOST:=localhost}" "${DB_PORT:=5432}" "${DB_NAME:?DB_NAME missing}" "${DB_TEST_NAME:?}"
: "${DB_APP_USER:?}" "${DB_APP_PASSWORD:?}" "${DB_MIGRATOR_USER:?}" "${DB_MIGRATOR_PASSWORD:?}"

PSQL="$(command -v psql || true)"
[[ -z "$PSQL" && -x /opt/homebrew/opt/postgresql@17/bin/psql ]] && PSQL=/opt/homebrew/opt/postgresql@17/bin/psql
[[ -z "$PSQL" ]] && { echo "psql not found. Install PostgreSQL 17 (see README)." >&2; exit 1; }

run_psql() {
  "$PSQL" -h "$DB_HOST" -p "$DB_PORT" -v ON_ERROR_STOP=1 -q "$@"
}

echo "Creating roles (if missing)..."
run_psql -d postgres \
  -v app_user="$DB_APP_USER" -v app_pw="$DB_APP_PASSWORD" \
  -v mig_user="$DB_MIGRATOR_USER" -v mig_pw="$DB_MIGRATOR_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'mig_user', :'mig_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'mig_user') \gexec
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_user', :'app_pw')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
-- Keep passwords in sync with server/.env if they were changed.
SELECT format('ALTER ROLE %I PASSWORD %L', :'mig_user', :'mig_pw') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'app_user', :'app_pw') \gexec
SQL

for DB in "$DB_NAME" "$DB_TEST_NAME"; do
  echo "Preparing database $DB..."
  run_psql -d postgres -v db="$DB" -v mig_user="$DB_MIGRATOR_USER" <<'SQL'
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'mig_user')
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SQL
  run_psql -d "$DB" -v db="$DB" -v app_user="$DB_APP_USER" -v mig_user="$DB_MIGRATOR_USER" <<'SQL'
-- Nobody except the owner may create objects in the public schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('ALTER SCHEMA public OWNER TO %I', :'mig_user') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
-- Tables the migrator creates (now or later) are readable/writable by the app, nothing more.
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
              :'mig_user', :'app_user') \gexec
SQL
done

echo "Done. Next: npm run db:migrate"
