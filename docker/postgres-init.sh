#!/bin/sh
# The app connects as piecard_app: no superuser, no table owner, so Row Level Security applies.
# Migrations and the piecard CLI connect as the owner (POSTGRES_USER).
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<SQL
CREATE ROLE piecard_app LOGIN PASSWORD '$APP_DB_PASSWORD';
GRANT USAGE ON SCHEMA public TO piecard_app;
ALTER DEFAULT PRIVILEGES FOR ROLE $POSTGRES_USER IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO piecard_app;
ALTER DEFAULT PRIVILEGES FOR ROLE $POSTGRES_USER IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO piecard_app;
SQL
