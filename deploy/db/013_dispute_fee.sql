-- Dispute fee ledger rows (013).
--
-- Stripe's dispute fee (DE: 20 EUR) never arrives as a webhook event, so
-- bookRefund writes it as its own ledger row (reason manual_adjustment, note
-- 'stripe dispute fee ...'). The ledger trigger from 003 only lets
-- refund/chargeback drive a balance negative — extend the exception to exactly
-- that note. Any other manual_adjustment (or a missing note) still cannot
-- overdraw, so hand-written corrections stay safe.
--
-- Apply after 012_usage_processed.sql:
--   docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
--     sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/013_dispute_fee.sql

begin;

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
  -- Refunds, chargebacks and the dispute-fee row may leave a debt; everything
  -- else must stay >= 0. COALESCE: a manual_adjustment with no note must
  -- never overdraw.
  if v_balance < 0 and new.reason not in ('refund', 'chargeback')
     and not (new.reason = 'manual_adjustment' and coalesce(new.note, '') like 'stripe dispute fee%') then
    raise exception 'insufficient credit for user %: balance % cents, delta % cents',
      new.user_id, v_balance - new.delta_cents, new.delta_cents
      using errcode = 'check_violation';
  end if;

  update users set balance_cents = v_balance where id = new.user_id;
  new.balance_after_cents := v_balance;
  return new;
end $$;

commit;
