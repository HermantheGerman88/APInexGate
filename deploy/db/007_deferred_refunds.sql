-- 007: Erstattungen, die vor dem paid-Event eintreffen, gehen nicht verloren.
--
-- Stripe kann `charge.refunded` vor `checkout.session.completed` zustellen
-- (Webhook-Retry, Zahlungsanbieter-Reihenfolge). Zu diesem Zeitpunkt ist die
-- Order noch nicht gutgeschrieben, es gibt also nichts zu stornieren. Statt den
-- Betrag zu verwerfen, wird die Erstattung hier vorgemerkt und beim paid-Event
-- in derselben Transaktion nachgezogen.
--
-- Ein Eintrag bleibt offen (applied_at is null), solange keine Zahlung mit
-- passender Order oder passendem Provider-Payment-Intent existiert.
--
--   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < deploy/db/007_deferred_refunds.sql

begin;

create table if not exists deferred_refunds (
  id                  bigint generated always as identity primary key,
  provider            payment_provider not null,
  event_id            text not null,
  event_type          text not null,
  kind                ledger_reason not null check (kind in ('refund', 'chargeback')),
  order_id            uuid references orders (id) on delete cascade,
  provider_payment_id text,
  refund_total_cents  bigint check (refund_total_cents is null or refund_total_cents > 0),
  payload             jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  applied_at          timestamptz,
  constraint deferred_refunds_target check (order_id is not null or provider_payment_id is not null),
  constraint deferred_refunds_event unique (provider, event_id)
);

create index if not exists deferred_refunds_payment_idx
  on deferred_refunds (provider, provider_payment_id)
  where applied_at is null;

create index if not exists deferred_refunds_order_idx
  on deferred_refunds (order_id)
  where applied_at is null;

comment on table deferred_refunds is
  'Refunds/chargebacks that arrived before the payment was credited; applied on the paid event.';

grant select, insert, update on deferred_refunds to apinex_app;
grant usage, select on all sequences in schema public to apinex_app;

commit;
