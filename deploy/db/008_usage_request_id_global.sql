-- 008: `usage_events.request_id` ist global eindeutig, nicht pro Gateway.
--
-- Der Gateway-Name kommt seit dieser Runde aus der Config (GATEWAY_NAME) und
-- nicht mehr aus dem Request-Body. Damit ist der Namensraum stabil; zusätzlich
-- erzwingt die Datenbank, dass eine Request-ID nur einmal existiert — auch wenn
-- später ein zweites Gateway gegen dieselbe DB schreibt. So kann ein Gateway,
-- dessen Zähler nach einem Restart wieder bei 1 beginnt, keinen Verbrauch
-- stillschweigend verschlucken (die zweite Zeile würde als Duplikat verworfen).
--
-- Vor dem Einspielen prüfen, ob Altbestände kollidieren:
--   select request_id, count(*) from usage_events group by request_id having count(*) > 1;
--
--   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
--     < deploy/db/008_usage_request_id_global.sql

begin;

alter table usage_events
  drop constraint if exists usage_events_request_key;

create unique index if not exists usage_events_request_id_key
  on usage_events (request_id);

comment on column usage_events.request_id is
  'Gateway request id; globally unique (UUID/ULID, never a counter that restarts).';

commit;
