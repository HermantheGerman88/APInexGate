# Datenbank + Admin-Maske (PostgreSQL 17 + Adminer)

Die Website bleibt statisch und braucht keine Datenbank. Dieses Overlay ist die
**Konten- und Guthaben-Datenbank** für den Betrieb: User, API-Keys, Bestellungen
und ein append-only Guthaben-Ledger. Als Maske läuft **Adminer** daneben — ein
Browser-Client, in dem du Tabellen durchsuchen, Zeilen bearbeiten und SQL
absetzen kannst. Beides ist kostenlos und läuft auf dem Vultr-VPS.

```
deploy/docker-compose.db.yml     Overlay: db + adminer
deploy/db/001_schema.sql         Schema, Trigger, Views, App-Rolle
deploy/db/002_payments.sql       Webhook-Log (payment_events) für den Payments-Service
deploy/db/003_payments_refunds.sql  Erstattungen/Chargebacks + Payment-Intent-Zuordnung
deploy/db/004_payments_refund_audit.sql  refunded_at, Invariante, Admin-Sichten
deploy/db/005_usage.sql          Usage-Events (idempotent) + admin_usage
deploy/db/006_checkout_idempotency.sql  Client-Key + Wiederverwendung offener Orders
deploy/db/007_deferred_refunds.sql  Erstattungen vor dem paid-Event (Nachziehen)
deploy/db/008_usage_request_id_global.sql  request_id global eindeutig
deploy/db/009_admin_deferred_refunds.sql  offene Erstattungen (Sichten)
deploy/db/010_deferred_refunds_resolution.sql  Abschluss-Vermerk für Vormerkungen
deploy/db/011_schema_migrations.sql  Migrations-Tracker (Stand + Prüfsummen)
deploy/db/012_usage_processed.sql  Abschluss-Vermerk für Usage-Zeilen
DATABASE.md                      diese Anleitung
```

## 1. Starten

```sh
cp deploy/.env.db.example deploy/.env.db
# POSTGRES_PASSWORD in deploy/.env.db setzen, z. B.:
openssl rand -base64 24
```

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml up -d
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml ps
```

Ein Befehl für Website + DB + Adminer: `WITH_DB=1 ./deploy.sh` (baut, prüft
Adminer und bricht bei Fehlern ab). `deploy/db/` wird beim **ersten** Start in
einen leeren `pg-data`-Volume eingespielt. Beide Container sind `healthy`, sobald `db` antwortet. Der
Website-Container ist davon unabhängig — die Seite funktioniert auch ohne DB.

## 2. Maske öffnen (nur über SSH-Tunnel)

Adminer lauscht ausschließlich auf `127.0.0.1:8081` des VPS. Von deinem Rechner:

```sh
ssh -L 8081:127.0.0.1:8081 deploy@<vps-ip>
# dann im Browser: http://127.0.0.1:8081
```

Login: **System** `PostgreSQL`, **Server** `db`, **Benutzer**/`POSTGRES_USER`,
**Passwort** aus `deploy/.env.db`, **Datenbank** = `POSTGRES_DB`.

Alternative ohne Tunnel (nur wenn du wirklich eine öffentliche URL brauchst):
Subdomain in Caddy mit Basic Auth, `caddy hash-password` erzeugt den Hash:

```
db.example.com {
    basic_auth {
        admin $2a$14$...   # Ausgabe von: caddy hash-password
    }
    reverse_proxy 127.0.0.1:8081
}
```

Adminer hat **Vollzugriff** auf die Datenbank (es ist ein DB-Client, keine
Rollen-Trennung). Deshalb: nie ohne Auth veröffentlichen, Port 8081 nicht in
der Firewall öffnen.

## 3. Was in der Maske liegt

| Tabelle | Inhalt |
| --- | --- |
| `users` | Konten: E-Mail (unique, case-insensitive), Anzeigename, Status, Sprache, `balance_cents`, Stripe-Customer-ID |
| `api_keys` | Keys als **sha256-Hash**, plus `key_prefix` (`apx_live_9f2c…`) für die Anzeige, Scopes, `last_used_at`, `revoked_at` |
| `orders` | Eine Zeile je Checkout bei einem Provider (`stripe`, `paypal`, `btcpay`, `nowpayments`, `coingate`, `manual`), Betrag, Status, Crypto-Asset/-Betrag/-TXID, `refunded_cents` (kumulierte Erstattung), `provider_payment_id` (Stripe PaymentIntent) |
| `credit_ledger` | Jede Geldbewegung: `topup`, `usage`, `refund`, `chargeback`, `bonus`, `manual_adjustment` — mit `balance_after_cents` |

Dazu vier **read-only Ansichten** (in Adminer als „Views“):

- `admin_users` — Konto + Guthaben in Euro + Anzahl aktiver Keys + bezahlte Summe + letzte Bestellung
- `admin_api_keys` — Keys mit E-Mail, ohne Hash
- `admin_orders` — Bestellungen mit E-Mail, Beträgen, Crypto-Details
- `admin_credit_history` — Ledger mit E-Mail und Saldo danach

## 4. Typische Handgriffe

**Guthaben buchen** (der einzige richtige Weg, `balance_cents` zu ändern) — in
Adminer unter *SQL-Befehl*:

```sql
select * from admin_adjust_credit('kunde@example.com', 500, 'Kulanz 5 EUR');
select * from admin_adjust_credit('kunde@example.com', -200, 'Korrektur Doppelbuchung');
```

**API-Key sperren:** in `api_keys` die Zeile öffnen, `revoked_at = now()`
setzen. Neuen Key anlegen:

```sql
insert into api_keys (user_id, name, key_prefix, key_hash)
select id, 'laptop', 'apx_live_9f2c', encode(sha256('DER_KLARTEXT_KEY'), 'hex')
from users where lower(email) = 'kunde@example.com';
```

**Erstattungen** bucht der Payments-Service automatisch aus den Stripe-Events
(`PAYMENTS.md` §5); von Hand nur der Ausnahmefall (z. B. gewonnener Dispute).

**Bestellung auf bezahlt setzen** (z. B. manuelle Zahlung):

```sql
update orders set status = 'paid', paid_at = now(), credited_cents = amount_cents
where id = '<order-id>';
insert into credit_ledger (user_id, order_id, delta_cents, reason)
select user_id, id, amount_cents, 'topup' from orders where id = '<order-id>';
```

## 5. Regeln, die die DB selbst durchsetzt

- `credit_ledger` ist **append-only**: `UPDATE`/`DELETE` werden abgewiesen. Für
  Korrekturen eine Gegenbuchung anlegen. Notfall-Schalter (nur als Superuser,
  nur in einer Session): `SET apinex.allow_ledger_edit = 'on';`
- **Kein Dispo bei Nutzung:** `usage`, `topup` und `manual_adjustment` dürfen das
  Guthaben nicht unter 0 drücken. **Ausnahme `refund`/`chargeback`:** eine
  Erstattung von bereits verbrauchtem Guthaben darf negativ werden — sonst wäre
  der Verlust unsichtbar. Einzige weitere Ausnahme (Migration 013): die
  automatisch gebuchte Dispute-Fee-Notiz (`stripe dispute fee …`). Parallele
  Webhooks werden über einen Row-Lock serialisiert.
- **Kein Doppel-Gutschreiben:** pro Bestellung ist genau eine `topup`-Buchung
  möglich (Unique-Index) — Webhook-Replays sind dadurch harmlos.
- `users.balance_cents` wird ausschließlich vom Ledger-Trigger gepflegt, nie
  von Hand überschreiben.
- Crypto-Orders brauchen `crypto_asset`; `credited_cents <= amount_cents` und
  seit 004 `refunded_cents <= credited_cents` — mehr als gutgeschrieben kann nie
  zurückgebucht werden.
- **Erstattungen bleiben nachvollziehbar:** `orders.refunded_cents` ist kumulativ,
  `refunded_at` markiert die erste Gegenbuchung, und die Sicht `admin_refunds`
  listet jede `refund`/`chargeback`-Buchung mit dem Saldo danach.
- **Usage ist idempotent und gedeckelt:** `usage_events` ist pro
  `(gateway, request_id)` eindeutig. Gebucht wird nur der gedeckte Teil
  (`billed_cents`); der Rest bleibt als `unbilled_cents` sichtbar, statt die
  Buchung abzulehnen.

## 6. Schema erneut anwenden

Das Schema ist idempotent (Typen/Tabellen/Indizes/Views/Trigger werden
abgesichert angelegt bzw. ersetzt):

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/001_schema.sql
```

Spätere Änderungen kommen als `002_*.sql`, `003_*.sql`, `004_*.sql` daneben —
`001` bleibt unverändert, damit frische und bestehende Installationen denselben
Stand erreichen. Auf einer bestehenden DB die noch fehlenden Dateien in
Reihenfolge einspielen:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/004_payments_refund_audit.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/005_usage.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/006_checkout_idempotency.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/007_deferred_refunds.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/008_usage_request_id_global.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/009_admin_deferred_refunds.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/010_deferred_refunds_resolution.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/011_schema_migrations.sql
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' < deploy/db/012_usage_processed.sql
```

## 6a. Migrations-Regeln (damit die 001-Fehlerklasse nicht wiederkommt)

`001` lief einmal ins Leere: `CREATE OR REPLACE VIEW` auf eine View, die
`003`/`004` längst verbreitert hatten — frisches Volume ok, bestehende DB
rot. Darum, kurz und verbindlich:

1. **Nur additiv.** Nie Spalten, Tabellen oder Views entfernen/umbenennen —
   neue Änderung = neue Datei `NNN_*.sql` daneben. Alte Dateien bleiben
   eingefroren: der Tracker (`011`) prüft sha256-Prüfsummen, jede Änderung
   an einer eingespielten Datei ist Drift (Exit 1, es wird nichts angewendet).
2. **Replay-safe.** Jede Datei muss zweimal hintereinander fehlerfrei laufen
   (Crash-Fenster des Trackers: Datei geschrieben, Zeile noch nicht).
   Muster: `IF NOT EXISTS`, `duplicate_object`-Fallback pro DO-Block — und
   Views per `DROP VIEW IF EXISTS` + `CREATE` statt `CREATE OR REPLACE`,
   sobald eine spätere Migration Spalten hinzufügt.
3. **Backfill in derselben Datei.** Datenmigration (UPDATE/Backfill) gehört zu
   der Datei, die die Spalte einführt — nie separat, nie von Hand.
4. **Replay-Test-Pflicht.** Neue Datei in `payments/test/migrations-replay.test.mjs`
   (`FILES`) aufnehmen; `node --test` in `payments/` muss grün sein — der
   zweite Durchlauf ist der eigentliche Test.

## 6b. Migrations-Tracker (`npm run migrate`)

Statt einzelne Dateien von Hand einzuspielen, wendet
`payments/scripts/migrate.mjs` alle `deploy/db/NNN_*.sql` der Reihe nach
genau einmal an. Stand hält `schema_migrations` (Migration `011`): Version,
sha256-Prüfsumme beim Einspielen, Zeitpunkt. Bereits erfasste Dateien werden
übersprungen; wurde eine erfasste Datei seither geändert, meldet der Runner
die Abweichung und wendet **nichts** an (Exit 1) — erst die Datei prüfen,
statt auf still veränderter Basis weiterzumachen. Exit 0: alles eingespielt
(oder nichts offen), Exit 2: nicht ausführbar (Env/DB/SQL-Fehler).

```sh
cd payments
npm run migrate                # fehlende einspielen (braucht DATABASE_URL)
npm run migrate -- --dry-run   # nur zeigen, was offen ist
npm run migrate -- --json      # maschinenlesbar für Deploy-Logs
```

Drift-Wache: Der Tages-Cron `deploy/cron/apinex-migrate` (5:00 Uhr) lässt
`migrate --dry-run --json` laufen. Erfolg ist still (nur Logzeile); Exit 1
(Drift) oder 2 (nicht ausführbar) mailt Cron sofort, und der ausbleibende
`last_success`-Heartbeat lässt den Watchdog zeitversetzt eskalieren.

Deploy-Einbindung: `WITH_PAYMENTS=1 ./deploy.sh` (Schritt 3/7) fährt einen
einzigen Apply-Lauf — der plant zuerst, bricht bei Drift ab ohne etwas
anzuwenden und spielt sonst scharf ein. Das Einspielen ist Replay-sicher,
ein zweiter Lauf schadet nicht. Ohne
Payments-Overlay überspringt Schritt 3/7 die Migrationen: Das Schema gehört
zum Payments-Service, ohne ihn bleibt die DB unangetastet.

## 7. Backup, Restore, Reset

```sh
# Backup (custom format)
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > apinex-$(date +%F).dump

# Restore
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db \
  sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < apinex-2026-11-26.dump
```

**Reset (löscht alle Konten und Buchungen):**

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml down
docker volume ls | grep pg-data          # Namen prüfen, z. B. apinex-website_pg-data
docker volume rm <volume-name>
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml up -d
```

## 7b. Automatisches Backup und Restore-Drill (Prod wird nie berührt)

Der Nacht-Cron `deploy/cron/apinex-backup` (3:10 Uhr) dumpt transaktions-
konsistent ins separate Volume `pg-backups` — eine Datei pro Tag plus
Prüfsumme, 30 Tage Retention, Erfolg per `last_success` an den Watchdog
gemeldet. Das Volume wird beim nächsten Compose-Redeploy aktiv.

Der Drill stellt **immer in einen eigenen Container mit eigenem Volume**
wieder her, nie in `db`. Verboten im Drill: `docker compose down -v`, ein
Restore in `db`, `volume rm` auf irgendetwas außer dem Drill-Volume.

```sh
cd /opt/apinex
DATUM=2026-11-27   # neuester Dump in pg-backups

# 1. Prüfsumme (liest nur, beweist Integrität vor dem Restore)
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
  -f deploy/docker-compose.payments.yml exec -T db \
  sha256sum -c /backups/apinex-$DATUM.sha256

# 2. Drill-Container auf EIGENEM Volume (Prod-Namen kommen hier nicht vor)
docker volume create apinex_drill_restore
docker run -d --name db-drill --network apinex_default \
  -v apinex_drill_restore:/var/lib/postgresql/data \
  -e POSTGRES_PASSWORD=drill-nur-lokal -e POSTGRES_DB=drill \
  postgres:17
until docker exec db-drill pg_isready -U postgres; do sleep 2; done

# 3. Einspielen. Der Dump enthält GRANTs an die App-Rolle, legt sie aber mit
# --no-owner nicht an — Rolle vorab erzeugen, sonst scheitern nur die GRANTs
# (Exit 1, Daten landen trotzdem). Mit Rolle ist der Restore sauber Exit 0.
docker exec db-drill psql -U postgres -d drill -c "create role apinex_app nologin"
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
  -f deploy/docker-compose.payments.yml exec -T db \
  cat /backups/apinex-$DATUM.dump \
  | docker exec -i db-drill pg_restore -U postgres -d drill --no-owner

# 4. Verifikation, nur lesend: Zeilen plausibel, Migrations-Stand
# vollständig, Ledger-Invariante ohne Verletzung
docker exec db-drill psql -U postgres -d drill -c \
  "select 'users', count(*) from users union all \
   select 'orders', count(*) from orders union all \
   select 'usage_events', count(*) from usage_events union all \
   select 'credit_ledger', count(*) from credit_ledger;"
docker exec db-drill psql -U postgres -d drill -c \
  "select count(*) as verletzungen from ( \
     select user_id from credit_ledger group by user_id \
     having sum(delta_cents) != (select balance_cents from users u where u.id = user_id) \
   ) t;"
docker exec db-drill psql -U postgres -d drill -c \
  "select version from schema_migrations order by version;"

# 5. Aufräumen — ausschließlich Drill-Ressourcen mit exaktem Namen
docker rm -f db-drill
docker volume rm apinex_drill_restore
docker volume ls | grep -E 'pg-data|pg-backups'   # beide noch da
```

**Bestanden, wenn:** Prüfsumme grün → Restore Exit 0 → Zeilenzahlen
plausibel (> 0 in den Kerntabellen, sofern Prod nicht leer ist) →
0 Invarianten-Verletzungen → `schema_migrations` zeigt 001–012 →
Drill-Volume weg, `pg-data` und `pg-backups` unberührt. Rhythmus:
vierteljährlich sowie nach jedem Schemawechsel (`deploy/db/NNN_*`).

## 7c. Verschlüsseltes Offsite-Backup (VPS-Verlust abgedeckt)

Der lokale Dump schützt vor kaputter DB, nicht vor totem VPS: `pg-data` und
`pg-backups` liegen auf derselben Platte. Darum schiebt `deploy/cron/apinex-offsite`
(3:40 Uhr, nach dem lokalen Dump um 3:10 Uhr) jeden Nacht-Dump zusätzlich in
Hetzner Object Storage (`nbg1`, Nürnberg — entschieden: nah am EU-VPS,
günstig, kein Egress; R2/S3 bleiben über Endpoint/Region möglich).
Verschlüsselt mit age
(Public Key auf dem VPS, Private Key offline — der VPS kann nur
verschlüsseln, nie entschlüsseln), verifiziert per Checksumme vor und
Objektgröße nach dem Upload, Erfolg per `last_success` an den Watchdog
gemeldet. Offsite wird nie etwas gelöscht (Retention über eine
Lifecycle-Regel im Bucket, z. B. 90 Tage).

```sh
# 1. Schlüsselpaar OFFLINE erzeugen (nie auf dem VPS!)
age-keygen -o apinex-offsite-backup.key   # .key sicher/verschlüsselt ablegen
# → age1…-Zeile in deploy/.env.offsite als AGE_RECIPIENT eintragen

# 2. Bucket einmalig anlegen (Hetzner Console → Object Storage → Region
#    Nürnberg (nbg1), Name apinex-backups, privat, kein Public Access) +
#    Lifecycle-Regel 90 Tage; dazu einen S3-Key mit Schreibrecht nur auf
#    Bucket/Prefix (least privilege). In deploy/.env.offsite eintragen:
#    OFFSITE_S3_ENDPOINT=https://nbg1.your-objectstorage.com,
#    OFFSITE_S3_REGION=nbg1 (steht so schon im Example).

# 3. Auf dem VPS (einmalig):
sudo apt install -y age awscli
sudo install -d -o 1000 -g 1000 -m 700 /var/lib/apinex/heartbeat
sudo install -m 600 deploy/.env.offsite.example deploy/.env.offsite
sudoedit deploy/.env.offsite   # Bucket/Keys/AGE_RECIPIENT eintragen
sudo chmod 600 deploy/.env.offsite && sudo chown root:root deploy/.env.offsite
sudo install -m 600 deploy/cron/apinex-offsite /etc/cron.d/apinex-offsite
sudo install -m 644 deploy/logrotate/apinex /etc/logrotate.d/apinex
# MAILTO in /etc/cron.d/apinex-offsite anpassen (Platzhalter fängt nichts).

# 4. Testlauf von Hand (einmalig, mit echten Werten in deploy/.env.offsite):
cd /opt/apinex && set -a; . ./deploy/.env.offsite; set +a
./deploy/offsite/push-offsite.sh   # → „offsite ok: s3://… (N bytes)"
# Danach wie der Cron: Heartbeat prüfen, Watchdog grün.
```

**Restore aus Offsite** (Drill, berührt Prod nie — Container/Volumen wie in §7b):

```sh
# 1. Ciphertext + Checksumme holen (Dateiname = Tagesdatum)
aws --endpoint-url "$OFFSITE_S3_ENDPOINT" --region "$OFFSITE_S3_REGION" \
  s3 cp "s3://$OFFSITE_S3_BUCKET/nightly/apinex-<DATUM>.dump.age" ./
# 2. OFFLINE (oder auf einer vertrauenswürdigen Maschine) entschlüsseln:
age -d -i apinex-offsite-backup.key -o apinex-<DATUM>.dump apinex-<DATUM>.dump.age
sha256sum -c apinex-<DATUM>.sha256   # .sha256 ebenfalls aus dem Bucket
# 3. Weiter wie §7b ab Schritt 2 (eigener Container, eigenes Volume).
```

**Bestanden, wenn:** Push meldet `offsite ok`, Watchdog-Heartbeat `offsite`
frisch (`cat /var/lib/apinex/heartbeat/offsite`), und der Quartals-Drill
mindestens einmal aus der Offsite-Kopie statt aus `/backups` lief.

**RPO: 24 Stunden.** Der Offsite-Push läuft einmal pro Nacht (3:40 Uhr nach
dem 3:10-Uhr-Dump) — ein VPS-Verlust kostet also alles seit dem letzten
grünen Push, im schlechtesten Fall einen vollen Tag: bestellte und
bezahlt-gebuchte Orders, Ledger-Zeilen, Usage-Events. Die Zahlungsseite
lässt sich danach rekonstruieren (Provider haben ihre Datensätze, der
Reconcile findet paid-ohne-Topup); verbrauchtes Guthaben aus dem
verlorenen Fenster ist dagegen weg — Metering-Lücken lassen sich nicht
nachbuchen. Wer das Fenster kleiner braucht, muss den Push-Rhythmus
ändern, nicht die Retention.

Was daraus folgt: Retention muss die Entdeckungslatenz überleben — lokal
30 Tage für schnelle Restores, offsite 90 Tage per Lifecycle-Regel, damit
ein still korrupter Dump nicht altert, bevor ein Drill ihn je angefasst
hat. Und der Drill-Rhythmus (§7b: vierteljährlich plus nach jedem
Schemawechsel, mindestens einmal davon aus der Offsite-Kopie) muss
kürzer bleiben als die kürzeste Retention: Ein Backup, das nie
restauriert wurde, ist unbewiesen — bei 90 Tagen Retention und
Quartals-Drill beweist der Drill die Kette (holen, entschlüsseln,
einspielen) anhand je einer Generation, nicht jede Datei: Die
Unversehrtheit jeder einzelnen Datei belegen die Prüfsummen, die mit
jedem Dump entstehen und mitwandern.

## 8. Zugang für die spätere Payments-/API-Service

Das Schema legt die Rolle `apinex_app` an: `SELECT/INSERT/UPDATE` auf `users`,
`api_keys`, `orders`, aber auf dem Ledger nur `SELECT/INSERT` (Geld wird
gebucht, nie umgeschrieben). Login-Passwort einmalig setzen:

```sql
alter role apinex_app login password 'langes-zufallspasswort';
```

Verbindung dann über `postgres://apinex_app:…@127.0.0.1:5432/<POSTGRES_DB>`
(oder im Compose-Netz über `db:5432`). Der Superuser aus `deploy/.env.db` bleibt
für Adminer und Migrationen. Der Payments-Service (`PAYMENTS.md`) nutzt genau
diese Rolle; sein Webhook-Log steht in `payment_events` (Tabelle aus
`002_payments.sql`).

## 9. Grenzen

- Das ist die **Betriebs-Maske**, keine Kunden-Oberfläche: Endnutzer-Login,
  Key-Verwaltung im Browser und Abrechnung gehören in die App/API, nicht auf
  die statische Website.
- Es gibt noch keine Zahlungslogik: Webhooks von Stripe/PayPal/Crypto-Providern
  müssen die Orders und Ledger-Buchungen erst schreiben (nächster Schritt).
- Adminer zeigt Rohdaten. Wer eine geführte Oberfläche will (z. B. „Guthaben
  aufladen"-Button, Suche über Konten), bekommt später eine kleine Admin-Seite
  auf der API — die Views hier sind die Datengrundlage dafür.
