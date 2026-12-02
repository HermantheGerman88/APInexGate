-- 012: usage_events bekommen einen Abschluss-Vermerk.
--
-- ingestUsage schreibt die Zeile zuerst (billed 0, alles unbilled) und bucht
-- danach. Bricht etwas dazwischen ab, bleibt eine unfertige Zeile zurück, die
-- von einem späteren Retry heute nicht zu unterscheiden wäre: `billed = 0,
-- ledger_id = null` sieht genauso aus wie „kein Guthaben vorhanden".
-- `processed_at` schließt die Lücke — gesetzt heißt fertig gebucht (auch mit
-- billed 0), null heißt nie abgeschlossen. Ein Retry heilt genau solche
-- Zeilen einmalig nach; fertige Zeilen bleiben unberührt (kein Nachbelasten
-- nach einer Aufladung).
--
-- Backfill: alle Bestandszeilen gelten als abgeschlossen (sie stammen aus
-- Transaktionen, die entweder ganz oder gar nicht geschrieben haben).
--
--   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < deploy/db/012_usage_processed.sql

begin;

alter table usage_events
  add column if not exists processed_at timestamptz;

update usage_events set processed_at = created_at where processed_at is null;

comment on column usage_events.processed_at is
  'Set when billed/unbilled/ledger_id were finally written. Null means the row never completed and may be healed once by a retry.';

commit;
