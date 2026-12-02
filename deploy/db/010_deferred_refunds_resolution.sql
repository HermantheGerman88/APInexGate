-- 010: Erstattungs-Vormerkungen bekommen einen Abschluss-Vermerk.
--
-- Eine verwaiste Zeile (z. B. Order ist `expired`) wird nicht einfach gelöscht,
-- sondern mit applied_at + resolution = 'abandoned' geschlossen. Angewendete
-- bekommen resolution = 'applied'. So bleibt jede Vormerkung prüfbar: offen,
-- nachgezogen oder verworfen.
--
--   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < deploy/db/010_deferred_refunds_resolution.sql

begin;

-- Fail fast instead of queueing behind app traffic: if the locks are not
-- granted at once, the file aborts (and the migrate run with it) instead of
-- blocking the deploy.
set local lock_timeout = '10s';

-- Rerun-safe: a second run after a crash between the DDL below and the
-- tracker row is a no-op here instead of aborting the file at ADD COLUMN.
alter table public.deferred_refunds
  add column if not exists resolution text;

-- No IF NOT EXISTS for constraints even in Postgres 17, so the duplicate
-- Object fallback stays: same crash window as above, second run no-ops.
do $$ begin
  alter table public.deferred_refunds
    add constraint deferred_refunds_resolution
    check (resolution is null or resolution in ('applied', 'abandoned'));
exception when duplicate_object then null; end $$;

update public.deferred_refunds
   set resolution = 'applied'
 where applied_at is not null and resolution is null;

comment on column public.deferred_refunds.resolution is
  'How the row was closed: applied on the paid event, abandoned for an order that can never be paid.';

commit;
