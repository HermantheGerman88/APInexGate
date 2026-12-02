-- Usage billing (005).
--
-- The gateway reports every billable request here. Each event is booked exactly
-- once (`unique (gateway, request_id)`), and the ledger row covers only the part
-- the balance could pay for: `usage` may reach zero but never overdraw. The
-- unbilled remainder stays visible for reconciliation instead of failing the
-- whole batch.
--
-- Apply after 004:
--   docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
--     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/005_usage.sql

begin;

create table if not exists usage_events (
  id             bigint generated always as identity primary key,
  gateway        text not null default 'apinexgate',
  request_id     text not null check (char_length(request_id) between 1 and 200),
  user_id        uuid references users (id) on delete set null,
  api_key_id     uuid,
  model          text,
  input_tokens   bigint check (input_tokens is null or input_tokens >= 0),
  output_tokens  bigint check (output_tokens is null or output_tokens >= 0),
  amount_cents   bigint not null check (amount_cents >= 0),
  billed_cents   bigint not null default 0 check (billed_cents >= 0),
  unbilled_cents bigint not null default 0 check (unbilled_cents >= 0),
  ledger_id      bigint references credit_ledger (id),
  created_at     timestamptz not null default now(),
  constraint usage_events_request_key unique (gateway, request_id),
  constraint usage_events_split_check check (billed_cents + unbilled_cents = amount_cents)
);

create index if not exists usage_events_user_created_idx on usage_events (user_id, created_at desc);
create index if not exists usage_events_unbilled_idx
  on usage_events (created_at desc) where unbilled_cents > 0;

comment on table usage_events is
  'Billable gateway requests, deduplicated per (gateway, request_id). billed_cents is what the ledger booked; unbilled_cents is the remainder the balance could not cover.';

-- The service inserts an event and then fills billed/unbilled.
grant select, insert, update on usage_events to apinex_app;
grant usage, select on all sequences in schema public to apinex_app;

create or replace view admin_usage as
select
  e.id,
  e.created_at,
  u.email,
  e.gateway,
  e.model,
  e.input_tokens,
  e.output_tokens,
  round(e.amount_cents / 100.0, 2) as amount,
  round(e.billed_cents / 100.0, 2) as billed,
  round(e.unbilled_cents / 100.0, 2) as unbilled,
  e.request_id
from usage_events e
left join users u on u.id = e.user_id
order by e.created_at desc;

comment on view admin_usage is
  'Usage events incl. the unbilled remainder (balance was empty at booking time).';

commit;
