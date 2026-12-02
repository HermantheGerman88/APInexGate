-- Refund audit (004).
--
-- 003 already books refunds and chargebacks and allows a negative balance for
-- exactly those two reasons. This migration adds what the automatic
-- NOWPayments refund path and the admin mask still need:
--   * orders.refunded_at records when the first reversal was booked.
--   * a stricter check: never reverse more than was credited.
--   * admin_orders shows the timestamp; admin_refunds lists every booking.
--
-- Apply after 003:
--   docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
--     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/004_payments_refund_audit.sql

begin;

alter table orders add column if not exists refunded_at timestamptz;

-- Backfill: the last reversal booking per order is the best timestamp available
-- for rows that predate this column.
update orders o
   set refunded_at = l.created_at
  from (
    select order_id, max(created_at) as created_at
      from credit_ledger
     where reason in ('refund', 'chargeback') and order_id is not null
     group by order_id
  ) l
 where l.order_id = o.id and o.refunded_at is null;

do $$ begin
  alter table orders add constraint orders_refunded_within_credited
    check (refunded_cents <= credited_cents);
exception when duplicate_object then null; end $$;

comment on column orders.refunded_at is 'When the first refund or chargeback was booked for this order.';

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
  o.paid_at,
  o.refunded_at
from orders o
join users u on u.id = o.user_id;

comment on view admin_orders is 'Orders incl. refunded amount and timestamp; read-only view for the Adminer mask.';

-- Every reversal with the balance it produced, so a negative balance is
-- explainable without opening the JSON payloads.
create or replace view admin_refunds as
select
  l.id,
  l.created_at,
  u.email,
  o.id as order_id,
  coalesce(o.provider::text, '—') as provider,
  l.reason,
  round(l.delta_cents / 100.0, 2) as amount,
  round(l.balance_after_cents / 100.0, 2) as balance_after,
  l.note
from credit_ledger l
join users u on u.id = l.user_id
left join orders o on o.id = l.order_id
where l.reason in ('refund', 'chargeback')
order by l.created_at desc;

comment on view admin_refunds is 'Every refund and chargeback booking incl. the resulting balance.';

commit;
