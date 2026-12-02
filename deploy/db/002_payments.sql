-- Payments support: a deduplicated log of every verified provider webhook.
--
-- payment_events is what makes webhook handling exactly-once: the service
-- inserts the provider event id first, and a replay hits the unique constraint
-- and returns without touching the ledger. The payload keeps an audit trail of
-- what the provider actually sent.
--
-- Apply after 001_schema.sql (both run automatically on a fresh volume):
--   docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
--     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/002_payments.sql

begin;

create table if not exists payment_events (
  id          bigint generated always as identity primary key,
  provider    payment_provider not null,
  event_id    text not null,
  event_type  text not null,
  order_id    uuid references orders (id) on delete set null,
  payload     jsonb not null,
  received_at timestamptz not null default now(),
  constraint payment_events_provider_event_key unique (provider, event_id)
);

create index if not exists payment_events_order_idx on payment_events (order_id);
create index if not exists payment_events_received_idx on payment_events (received_at desc);

comment on table payment_events is 'Verified provider webhooks, deduplicated per (provider, event_id). Audit trail for every ledger booking.';

-- The payments service appends events; nobody edits them afterwards.
grant usage, select on all sequences in schema public to apinex_app;
grant select, insert on payment_events to apinex_app;

commit;
