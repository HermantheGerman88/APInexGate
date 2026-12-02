-- APInex account database: users, API keys, orders and prepaid credit.
--
-- Applied automatically by the postgres image the first time it initialises an
-- empty pg-data volume (/docker-entrypoint-initdb.d). Running it again on an
-- existing database is safe (types, tables, indexes, views and triggers are
-- idempotent):
--
--   docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
--     psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 < deploy/db/001_schema.sql
--
-- Design rules
--   * credit_ledger is append-only and the single source of truth for money.
--     users.balance_cents is maintained by trigger and rejects overdrafts.
--   * API keys are stored as sha256 hex only; key_prefix is for display.
--   * Every admin_* view is read-only and meant for the Adminer mask.
--   * The application (future payments/API service) uses role apinex_app,
--     which may append ledger rows but never rewrite or delete them.

begin;

-- Enum types (guarded so re-runs do not fail) ------------------------------

do $$ begin
  create type user_status as enum ('active', 'suspended', 'deleted');
exception when duplicate_object then null; end $$;

do $$ begin
  create type payment_provider as enum ('stripe', 'paypal', 'btcpay', 'nowpayments', 'coingate', 'manual');
exception when duplicate_object then null; end $$;

do $$ begin
  create type order_status as enum ('pending', 'paid', 'failed', 'refunded', 'expired');
exception when duplicate_object then null; end $$;

do $$ begin
  create type ledger_reason as enum ('topup', 'usage', 'refund', 'chargeback', 'bonus', 'manual_adjustment');
exception when duplicate_object then null; end $$;

-- Users --------------------------------------------------------------------

create table if not exists users (
  id                 uuid primary key default gen_random_uuid(),
  email              text not null check (position('@' in email) > 1),
  display_name       text,
  status             user_status not null default 'active',
  locale             text not null default 'en' check (locale in ('en', 'de', 'zh')),
  currency           char(3) not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  balance_cents      bigint not null default 0 check (balance_cents >= 0),
  stripe_customer_id text,
  email_verified_at  timestamptz,
  notes              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create unique index if not exists users_email_key on users (lower(email));
create unique index if not exists users_stripe_customer_key
  on users (stripe_customer_id) where stripe_customer_id is not null;

comment on table users is 'Customer accounts. balance_cents is derived from credit_ledger (trigger-maintained).';
comment on column users.balance_cents is 'Prepaid credit in minor units (cents). Never edit by hand: book a ledger row instead.';

-- API keys -----------------------------------------------------------------

create table if not exists api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  name         text not null default 'default',
  key_prefix   text not null check (char_length(key_prefix) between 6 and 20),
  key_hash     text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes       text[] not null default array['chat:read', 'chat:write'],
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  constraint api_keys_hash_unique unique (key_hash)
);

create index if not exists api_keys_user_idx on api_keys (user_id);
create index if not exists api_keys_prefix_idx on api_keys (key_prefix);

comment on table api_keys is 'Hashed API keys. key_hash = sha256 hex of the full key; the plaintext is never stored.';

-- Orders -------------------------------------------------------------------

create table if not exists orders (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references users (id) on delete restrict,
  provider          payment_provider not null,
  provider_order_id text,
  status            order_status not null default 'pending',
  amount_cents      bigint not null check (amount_cents > 0),
  currency          char(3) not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  credited_cents    bigint not null default 0 check (credited_cents >= 0),
  crypto_asset      text,
  crypto_amount     numeric(38, 18) check (crypto_amount is null or crypto_amount > 0),
  crypto_txid       text,
  metadata          jsonb not null default '{}'::jsonb,
  paid_at           timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint orders_credited_within_amount check (credited_cents <= amount_cents),
  -- The customer picks the coin on the provider page, so a pending crypto
  -- order has no asset yet. A paid one must carry it.
  constraint orders_crypto_fields check (
    provider not in ('btcpay', 'nowpayments', 'coingate')
    or status <> 'paid'
    or crypto_asset is not null
  )
);

create unique index if not exists orders_provider_ref_key
  on orders (provider, provider_order_id) where provider_order_id is not null;
create index if not exists orders_user_created_idx on orders (user_id, created_at desc);
create index if not exists orders_status_idx on orders (status);

comment on table orders is 'One row per checkout attempt at any provider (Stripe, PayPal, BTCPay, NOWPayments, CoinGate, manual).';

-- Credit ledger ------------------------------------------------------------

create table if not exists credit_ledger (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null references users (id) on delete cascade,
  order_id            uuid references orders (id) on delete set null,
  delta_cents         bigint not null check (delta_cents <> 0),
  balance_after_cents bigint not null check (balance_after_cents >= 0),
  reason              ledger_reason not null,
  note                text,
  created_at          timestamptz not null default now()
);

-- A paid order may be credited exactly once (webhook replays are harmless).
create unique index if not exists credit_ledger_topup_once
  on credit_ledger (order_id) where order_id is not null and reason = 'topup';
create index if not exists credit_ledger_user_created_idx on credit_ledger (user_id, created_at desc);

comment on table credit_ledger is 'Append-only money movements. Never UPDATE/DELETE: book a correcting entry.';

-- Keep updated_at fresh ----------------------------------------------------

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists users_set_updated_at on users;
create trigger users_set_updated_at before update on users
  for each row execute function set_updated_at();

drop trigger if exists orders_set_updated_at on orders;
create trigger orders_set_updated_at before update on orders
  for each row execute function set_updated_at();

-- Ledger: compute balance, reject overdraft --------------------------------

create or replace function credit_ledger_apply() returns trigger
language plpgsql as $$
declare
  v_balance bigint;
begin
  -- Lock the account row: concurrent webhooks for one user are serialised.
  select balance_cents into v_balance from users where id = new.user_id for update;
  if v_balance is null then
    raise exception 'user % does not exist', new.user_id using errcode = 'foreign_key_violation';
  end if;

  v_balance := v_balance + new.delta_cents;
  if v_balance < 0 then
    raise exception 'insufficient credit for user %: balance % cents, delta % cents',
      new.user_id, v_balance - new.delta_cents, new.delta_cents
      using errcode = 'check_violation';
  end if;

  update users set balance_cents = v_balance where id = new.user_id;
  new.balance_after_cents := v_balance;
  return new;
end $$;

drop trigger if exists credit_ledger_apply_trg on credit_ledger;
create trigger credit_ledger_apply_trg before insert on credit_ledger
  for each row execute function credit_ledger_apply();

-- Ledger: append-only (break-glass switch for real emergencies) ------------

create or replace function credit_ledger_immutable() returns trigger
language plpgsql as $$
begin
  if current_setting('apinex.allow_ledger_edit', true) = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  raise exception 'credit_ledger is append-only; book a correcting entry instead (bypass: SET apinex.allow_ledger_edit = ''on'')'
    using errcode = 'insufficient_privilege';
end $$;

drop trigger if exists credit_ledger_immutable_trg on credit_ledger;
create trigger credit_ledger_immutable_trg before update or delete on credit_ledger
  for each row execute function credit_ledger_immutable();

-- Admin helpers ------------------------------------------------------------

-- Book a manual correction from the Adminer mask:
--   select * from admin_adjust_credit('customer@example.com', 500, 'goodwill 5 EUR');
create or replace function admin_adjust_credit(
  p_email text,
  p_delta_cents bigint,
  p_note text default null
) returns credit_ledger
language plpgsql as $$
declare
  v_user_id uuid;
  v_row credit_ledger;
begin
  select id into v_user_id from users where lower(email) = lower(p_email);
  if v_user_id is null then
    raise exception 'no user with email %', p_email using errcode = 'no_data_found';
  end if;

  insert into credit_ledger (user_id, delta_cents, reason, note)
  values (v_user_id, p_delta_cents, 'manual_adjustment', p_note)
  returning * into v_row;

  return v_row;
end $$;

-- Read-only views for the mask ---------------------------------------------

create or replace view admin_users as
select
  u.id,
  u.email,
  u.display_name,
  u.status,
  u.locale,
  round(u.balance_cents / 100.0, 2) as balance,
  u.currency,
  (select count(*) from api_keys k
    where k.user_id = u.id and k.revoked_at is null
      and (k.expires_at is null or k.expires_at > now())) as active_keys,
  round((select coalesce(sum(o.amount_cents), 0) from orders o
    where o.user_id = u.id and o.status = 'paid') / 100.0, 2) as paid_total,
  (select max(o.created_at) from orders o where o.user_id = u.id) as last_order_at,
  u.email_verified_at,
  u.created_at,
  u.notes
from users u;

create or replace view admin_api_keys as
select
  k.id,
  u.email,
  k.name,
  k.key_prefix,
  k.scopes,
  k.last_used_at,
  k.expires_at,
  k.revoked_at,
  k.created_at
from api_keys k
join users u on u.id = k.user_id;

-- DROP+CREATE like 003/004 (not OR REPLACE): later migrations widened this view,
-- so replaying the original definition must not fail on the newer columns.
drop view if exists admin_orders;

create view admin_orders as
select
  o.id,
  o.created_at,
  u.email,
  o.provider,
  o.status,
  round(o.amount_cents / 100.0, 2) as amount,
  o.currency,
  round(o.credited_cents / 100.0, 2) as credited,
  o.crypto_asset,
  o.crypto_amount,
  o.crypto_txid,
  o.provider_order_id,
  o.paid_at
from orders o
join users u on u.id = o.user_id;

create or replace view admin_credit_history as
select
  l.id,
  l.created_at,
  u.email,
  l.reason,
  round(l.delta_cents / 100.0, 2) as delta,
  round(l.balance_after_cents / 100.0, 2) as balance_after,
  l.order_id,
  l.note
from credit_ledger l
join users u on u.id = l.user_id;

-- Application role for the future payments/API service ---------------------

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'apinex_app') then
    create role apinex_app nologin;
  end if;
end $$;

grant usage on schema public to apinex_app;
grant select, insert, update on users to apinex_app;
grant select, insert, update on api_keys to apinex_app;
grant select, insert, update on orders to apinex_app;
-- Append-only: no update/delete on the ledger.
grant select, insert on credit_ledger to apinex_app;
grant usage, select on all sequences in schema public to apinex_app;
grant execute on function admin_adjust_credit(text, bigint, text) to apinex_app;

commit;
