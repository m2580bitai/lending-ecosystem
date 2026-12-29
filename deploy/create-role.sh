#!/bin/sh
# Runs once when the database is created. The app gets its own role, so row level security applies.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -v pw="$APP_DB_PASSWORD" <<'SQL'
CREATE ROLE vedic_app LOGIN PASSWORD :'pw';
CREATE DATABASE vedic OWNER vedic_app;
SQL
