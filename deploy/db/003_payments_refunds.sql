-- Automatic refunds and chargebacks (003).
--
-- Stripe reports money going back as `charge.refunded` (cumulative
-- amount_refunded) and `charge.dispute.created`. Both are booked here instead
-- of being fixed by hand in Adminer:
--   * orders.refunded_cents tracks the cumulative reversed amount per order,
--     so partial refunds book only the delta and replays book nothing.
--   * orders.provider_payment_id stores the Stripe PaymentIntent, because
--     charge/dispute events carry that id and no client_reference_id.
--   * users.balance_cents may go negative for `refund`/`chargeback` only:
--     the money was already spent, so the debt has to be visible. Usage and
--     manual corrections still cannot overdraw.
--
-- Apply after 002_payments.sql:
--   docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
--     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/003_payments_refunds.sql

begin;

alter table orders add column if not exists provider_payment_id text;
alter table orders add column if not exists refunded_cents bigint not null default 0;

do $$ begin
  alter table orders add constraint orders_refunded_within_amount
    check (refunded_cents >= 0 and refunded_cents <= amount_cents);
exception when duplicate_object then null; end $$;

create unique index if not exists orders_provider_payment_key
  on orders (provider, provider_payment_id) where provider_payment_id is not null;

comment on column orders.provider_payment_id is 'Provider-side payment id (Stripe PaymentIntent) used to match refund and dispute events.';
comment on column orders.refunded_cents is 'Cumulative amount returned to the customer (refunds + chargebacks), in minor units.';

-- Drop the "never negative" guards: they were right for a pure prepaid wallet,
-- but a refund of already-spent credit must be recordable. The ledger trigger
-- below keeps usage and manual corrections non-negative.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'users'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%balance_cents >= 0%'
  loop
    execute format('alter table users drop constraint %I', c.conname);
  end loop;

  for c in
    select conname from pg_constraint
     where conrelid = 'credit_ledger'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%balance_after_cents >= 0%'
  loop
    execute format('alter table credit_ledger drop constraint %I', c.conname);
  end loop;
end $$;

create or replace function credit_ledger_apply() returns trigger
language plpgsql as $$
declare
  v_balance bigint;
begin
  select balance_cents into v_balance from users where id = new.user_id for update;
  if v_balance is null then
    raise exception 'user % does not exist', new.user_id using errcode = 'foreign_key_violation';
  end if;

  v_balance := v_balance + new.delta_cents;
  -- Refunds and chargebacks may leave a debt; everything else must stay >= 0.
  if v_balance < 0 and new.reason not in ('refund', 'chargeback') then
    raise exception 'insufficient credit for user %: balance % cents, delta % cents',
      new.user_id, v_balance - new.delta_cents, new.delta_cents
      using errcode = 'check_violation';
  end if;

  update users set balance_cents = v_balance where id = new.user_id;
  new.balance_after_cents := v_balance;
  return new;
end $$;

-- CREATE OR REPLACE cannot add a column in the middle of a view, so replace it.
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
  round(o.refunded_cents / 100.0, 2) as refunded,
  o.crypto_asset,
  o.crypto_amount,
  o.crypto_txid,
  o.provider_order_id,
  o.provider_payment_id,
  o.paid_at
from orders o
join users u on u.id = o.user_id;

comment on view admin_orders is 'Orders incl. cumulative refunded amount; read-only view for the Adminer mask.';

commit;
