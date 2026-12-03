# Svix einrichten — Development erledigt, Production offen

Kunden-Webhooks laufen über Svix: Der Payments-Service schickt pro Geld-Event
genau eine Nachricht (`svix.message.create`), Svix signiert, wiederholt und
protokolliert die Zustellung. Kein Kunden-Endpoint wird je direkt vom Service
angesprochen (`payments/src/webhooks.mjs`; fail-open: die Buchung bleibt, auch
wenn Svix fehlschlägt).

## Status (03.12.2026)

> **Production ist noch nicht eingerichtet.** Es gibt aktuell nur die
> Development-App mit Test-Key (`testsk_…`, EU). Für Production braucht es
> einen separaten `sk_…`-Key (Label in der privaten Key-Datei:
> `SVIX_PROD_API_KEY`; die Container-Variable bleibt `SVIX_API_KEY`) und dort
> dieselbe App plus die fünf Event-Typen; Svix kopiert sie nicht zwischen
> Environments. Ohne diesen Key bleiben Kunden-Webhooks bewusst aus. Der
> Svix-Dashboard-Tab ist eingeloggt, zeigt aber `Viewing Test Data` /
> Development.

Bereits eingerichtet und serverseitig geprüft:

- **Application** `APInexGate` existiert (ID steht in `deploy/.env.svix`, nicht im Repo).
- **Alle fünf Event-Typen** sind vorhanden: `order.paid`, `payment.refunded`,
  `payment.disputed`, `payment.reinstated`, `payment.refund_pending`.
- **Genau eine Test-Nachricht** wurde gesendet (`order.paid`, `eventId`
  `e2e-…`) und per API read-back bestätigt. Die App hat **0 Endpunkte** —
  es wurde also nichts an einen Kunden ausgeliefert.
- **Region:** `https://api.eu.svix.com`. Ein Key aus einer anderen Region
  antwortet hier `401/403`; dann `SVIX_SERVER_URL` passend setzen.
- **VPS:** `deploy/.env.svix` ist gitignored und liegt daher **nicht** im
  VPS-Klon. Für einen Payments-Deploy die **Production**-Datei
  `deploy/.env.svix.prod` als `deploy/.env.svix` auf den VPS kopieren:
  (`scp deploy/.env.svix.prod ubuntu@host:/home/ubuntu/apinex/deploy/.env.svix`).
  Nie die lokale Development-Datei nehmen; sonst startet der Service mit dem
  Test-Key (oder ohne Webhooks, wenn der Key leer ist).

Der API-Key liegt **außerhalb des Repos** in der privaten Schlüsseldatei
(hier: `OneDrive/Dokumente/svix.md`). Er wird nie in Chat, Log, Screenshot oder
Repo kopiert. `deploy/.env.svix` ist gitignored und enthält nur die drei
Laufzeitwerte für den Container.

## 1. Dashboard-Login (optional, nur zum Nachsehen)

1. https://dashboard.svix.com öffnen und einloggen.
2. Oben das Environment prüfen: **Development** (später separat **Production**).
3. Region EU bestätigen (`https://api.eu.svix.com`).

Das Dashboard ist für die Einrichtung **nicht nötig** — das Skript macht
dieselben Schritte über die offizielle API und ist wiederholbar. Die
Test-Nachricht ist unter **Applications → APInexGate → Recent Messages** nur
sichtbar, wenn Dashboard-Account und Region zum API-Key passen; die hier
eingeloggte Ansicht (`Viewing Test Data`, `My App`) passt nicht. Die API ist
die maßgebliche Quelle.

## 2. API-Key (pro Environment)

1. Links **API Access** öffnen.
2. **Create API key** (Development zuerst, später nochmal in Production).
3. Key sofort in die private Schlüsseldatei außerhalb des Repos legen, als
   beschriftete Zeile:
   - Development/Test: `SVIX_API_KEY=testsk_…eu`
   - Production/Live: `SVIX_PROD_API_KEY=sk_…eu`

   Wichtig: `SVIX_PROD_API_KEY` ist nur die Beschriftung in dieser privaten
   Schlüsseldatei für das Provisioning-Skript. Der Payments-Container liest
   weiterhin `SVIX_API_KEY` aus `deploy/.env.svix` — auf dem VPS steht dort
   der Production-Key, lokal der Test-Key.
4. Alternativ als Env var setzen: `SVIX_API_KEY='…'`.

Ein abgeschnittener Key, das falsche Environment oder die falsche Region sind
die drei häufigsten `401/403`-Ursachen.

## 3. Alles anlegen: ein Skript, idempotent

`payments/scripts/svix-provision.mjs` legt Application, Event-Typen und
optional einen Endpunkt an. Ohne `--apply` ist es ein reiner Lese-Plan.

```sh
# 1) Plan (schreibt nichts)
node payments/scripts/svix-provision.mjs \
  --key-file "/pfad/zu/svix.md" --app-name APInexGate

# 2) Anwenden: fehlende App/Typen anlegen, Laufzeitwerte nach deploy/.env.svix
node payments/scripts/svix-provision.mjs \
  --key-file "/pfad/zu/svix.md" --app-name APInexGate --apply

# 3) Optional: genau eine Test-Nachricht (billable, erreicht echte Endpunkte)
node payments/scripts/svix-provision.mjs \
  --key-file "/pfad/zu/svix.md" --app-name APInexGate --apply --send-test

# 4) Optional: einen Kunden-Endpunkt direkt mit anlegen
node payments/scripts/svix-provision.mjs \
  --key-file "/pfad/zu/svix.md" --app-name APInexGate --apply \
  --endpoint https://kunde.example/webhooks/apinex
```

Das Skript:

- findet die App über `--app-name` (Default `APInexGate`) oder `--app-id`,
- legt fehlende Event-Typen an; `409 Conflict` gilt als „schon da“ (kein Fehler),
- schreibt `deploy/.env.svix` mit `SVIX_API_KEY`, `SVIX_APP_ID`,
  `SVIX_SERVER_URL` (gitignored, Key wird nie ausgegeben). Auf POSIX gilt
  Modus 0600; unter Windows die ACL einmal einschränken:
  `icacls deploy\.env.svix /inheritance:r /grant:r "%USERNAME%:F"`.
- sendet **nur** mit `--send-test` genau eine Nachricht,
- bricht bei falscher Region mit Hinweis ab und nennt den Key nie in Fehlern.

Der alte Aufruf bleibt kompatibel: `payments/scripts/svix-setup.sh` ist jetzt
ein Wrapper auf das Node-Skript (`--no-apply` für den Lese-Plan).

Optionen: `--server-url`, `--app-id`, `--endpoint-description`,
`--env-file PATH`, `--no-env-file`, `--json`, `--help`.

### Event-Typen (kanonische Liste)

Quelle: `payments/scripts/svix-event-types.setup.json` und
`KEY_EVENT_TYPES` in `payments/src/webhooks.mjs`.

| Name | Beschreibung |
| --- | --- |
| `order.paid` | Payment booked, credits added |
| `payment.refunded` | Payment refunded |
| `payment.disputed` | Payment disputed / chargeback opened |
| `payment.reinstated` | Dispute resolved in merchant favor |
| `payment.refund_pending` | Refund pending, deferred |

### Variante ohne Skript (Dashboard)

**Event Types → Add** und die fünf Namen eintragen; **Applications → Add
Application** für die App. Gleiches Ergebnis, nur nicht idempotent und ohne
Prüfsumme. Für Production dieselben fünf Typen dort erneut anlegen — Svix
kopiert Event-Typen nicht zwischen Environments.

## 4. Service verdrahten

`deploy/docker-compose.payments.yml` lädt **beide** Dateien:

```yaml
env_file:
  - path: ./deploy/.env.payments
  - path: ./deploy/.env.svix      # optional, vom Skript geschrieben
    required: false
```

Damit rotiert ein neuer Webhook-Key, ohne die Stripe-/NOWPayments-Secrets
anzufassen. Inhalt von `deploy/.env.svix` (Beispiel, echte Werte nur dort):

```sh
SVIX_API_KEY=<key>
SVIX_APP_ID=<app_…>
SVIX_SERVER_URL=https://api.eu.svix.com
```

Dann:

```sh
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
  -f deploy/docker-compose.payments.yml up -d payments
docker logs payments --tail 20
```

Leer lassen = Feature aus: Zahlungen und Ledger laufen weiter, es gehen nur
keine Kunden-Webhooks raus. Key ohne App-ID bricht den Start bewusst ab. Ein
fehlgeschlagener Aufruf wird als `svix_send_failed` geloggt und bucht nie
zurück.

## 5. Production wiederholen

- Im Dashboard oben auf **Production** schalten (eigenes Environment).
- Eigenen Key `sk_…` und eigene App anlegen; die fünf Typen dort erneut.
- Skript mit dem Prod-Key und eigenem Env-File laufen lassen:

```sh
SVIX_SERVER_URL='https://api.eu.svix.com' \
  node payments/scripts/svix-provision.mjs \
  --key-file "/pfad/zu/svix-prod.md" --app-name APInexGate \
  --apply --env-file deploy/.env.svix.prod
```

- `deploy/.env.svix.prod` ist die lokale Production-Datei und überschreibt den
  Development-Key in `deploy/.env.svix` **nicht**. Auf dem VPS als
  `deploy/.env.svix` ablegen (die Compose-Datei liest nur diesen Namen):

  ```sh
  scp deploy/.env.svix.prod ubuntu@host:/home/ubuntu/apinex/deploy/.env.svix
  ```

- Danach `payments` neu starten und `docker logs payments --tail 20` prüfen.

## 6. Prüfen (ohne Key auszugeben)

```sh
# App + Event-Typen lesen (Plan-Modus)
node payments/scripts/svix-provision.mjs --key-file "/pfad/zu/svix.md" --json

# Letzte Nachrichten der App (Key aus der Datei, nie als Argument)
SVIX_APP_ID="$(sed -n 's/^SVIX_APP_ID=//p' deploy/.env.svix)" \
node -e '
const fs=require("fs");
const raw=fs.readFileSync(process.argv[1],"utf8");
const key=(raw.match(/^Key:\s*(\S+)/m)||raw.match(/^SVIX_(?:PROD_)?API_KEY=(\S+)/m)||[])[1];
if(!key) throw new Error("no Key: or SVIX_API_KEY= line in the key file");
const app=process.env.SVIX_APP_ID;
fetch(`https://api.eu.svix.com/api/v1/app/${app}/msg/?limit=10`,{headers:{Authorization:`Bearer ${key}`}})
  .then(r=>r.json()).then(j=>console.log((j.data||[]).map(m=>[m.id,m.eventType,m.eventId])));
' "/pfad/zu/svix.md"
```

Im Dashboard: **Applications → APInexGate → Recent Messages**, sofern der
Dashboard-Account und die Region zum API-Key passen. Der hier eingeloggte
Tab zeigt `Viewing Test Data`, Region/Account können abweichen (dort stand
`My App`, nicht `APInexGate`); die API ist die maßgebliche Quelle. Ohne
Endpunkt steht `No attempts` — das ist normal und kein Fehler.

## Troubleshooting (kurz)

| Symptom | Ursache | Fix |
| --- | --- | --- |
| 401/403 | Key abgeschnitten, falsches Environment oder falsche Region | Key neu kopieren, `SVIX_SERVER_URL` prüfen (`api.eu.svix.com`) |
| 404 `Application not found` | `app_id` aus anderem Environment oder Platzhalter | `--app-name` nutzen oder echte `app_…` aus derselben Ansicht |
| Nachricht fehlt im Dashboard | Falsche App/Environment, Event-Typ fehlt | Plan-Modus laufen lassen, Typ anlegen |
| `No attempts` | Kein Kunden-Endpunkt | Kein Fehler — Attempts erst mit Endpoint |
| Start bricht mit `SVIX_APP_ID is required` | Key gesetzt, App-ID leer | `deploy/.env.svix` prüfen |
| `svix_send_failed` im Log | Svix nicht erreichbar/Key falsch | Key/Region prüfen; Buchung bleibt bestehen |

Quellen: Svix-Docs „Event Types“ (`POST /api/v1/event-type`, Auth
`Bearer AUTH_TOKEN`, EU-Host `api.eu.svix.com`), „API keys“ (Keys pro
Environment, Seite „API Access“), SDK-Optionen `serverUrl`/`requestTimeout`
(`node_modules/svix/src/index.ts`).
