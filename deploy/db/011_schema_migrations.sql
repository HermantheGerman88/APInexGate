-- 011: welche Migrationen sind eingespielt — und noch unverändert?
--
-- `schema_migrations` hält pro Datei aus deploy/db/ genau eine Zeile:
-- Version (Dateiname ohne .sql), sha256-Prüfsumme beim Einspielen und
-- Zeitpunkt. Der Runner scripts/migrate.mjs spielt jede Datei genau einmal
-- ein und bricht ab, sobald eine bereits eingespielte Datei seither geändert
-- wurde (statt stillschweigend auf einer abgewichenen Basis weiterzumachen).
--
--   npm run migrate            # aus payments/: fehlende anwenden
--   npm run migrate -- --dry-run [--json]
--
-- Manuell wie alle anderen Dateien (DATABASE.md §6):
--
--   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < deploy/db/011_schema_migrations.sql

begin;

create table if not exists schema_migrations (
  version     text primary key,
  checksum    text not null check (checksum ~ '^[0-9a-f]{64}$'),
  applied_at  timestamptz not null default now()
);

comment on table schema_migrations is
  'Applied deploy/db migrations: one row per file, with the sha256 seen at apply time.';
comment on column schema_migrations.checksum is
  'sha256 of the migration file when it was applied; a mismatch means the file changed afterwards.';

commit;
