-- 009: offene Erstattungen sichtbar machen.
--
-- Eine Erstattung, die vor der Zahlung eintrifft, wartet in deferred_refunds auf
-- das paid-Event. Bleibt sie offen, ist entweder die Zahlung nie eingetroffen
-- (abgebrochene Session) oder die Zuordnung ist kaputt. Beides muss jemand
-- sehen, nicht nur die Tabelle.
--
--   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < deploy/db/009_admin_deferred_refunds.sql

begin;

-- Nur offene Vormerkungen, mit Alter in Stunden und dem Konto, sofern die
-- Order schon existiert. `full_credit` markiert Erstattungen ohne Betrag
-- (NOWPayments erstattet immer die ganze Gutschrift).
create or replace view admin_deferred_refunds as
select
  d.id,
  d.created_at,
  now() - d.created_at                                        as age,
  floor(extract(epoch from now() - d.created_at) / 3600)::int as age_hours,
  d.provider,
  d.event_type,
  d.kind,
  case
    when d.refund_total_cents is null then null
    else round(d.refund_total_cents / 100.0, 2)
  end                                                         as amount,
  d.refund_total_cents,
  d.refund_total_cents is null                                as full_credit,
  d.order_id,
  o.status                                                    as order_status,
  u.email,
  d.provider_payment_id,
  d.event_id
from deferred_refunds d
left join orders o on o.id = d.order_id
left join users u on u.id = o.user_id
where d.applied_at is null;

-- Eine Zeile für die Adminer-Maske: wie viele offen sind, wie alt der älteste
-- ist und wie viele die üblichen Schwellen überschritten haben.
create or replace view admin_deferred_refunds_summary as
select
  count(*)::int                                                             as open_count,
  min(created_at)                                                           as oldest_created_at,
  coalesce(floor(extract(epoch from now() - min(created_at)) / 3600), 0)::int as oldest_age_hours,
  count(*) filter (where created_at < now() - interval '1 day')::int        as over_1_day,
  count(*) filter (where created_at < now() - interval '3 days')::int       as over_3_days,
  count(*) filter (where created_at < now() - interval '7 days')::int       as over_7_days
from deferred_refunds
where applied_at is null;

comment on view admin_deferred_refunds is
  'Refunds/chargebacks waiting for a matching payment; read-only view for the Adminer mask.';
comment on view admin_deferred_refunds_summary is
  'Open deferred refunds: count, oldest age and rows past 1/3/7 days.';

grant select on admin_deferred_refunds, admin_deferred_refunds_summary to apinex_app;

commit;
