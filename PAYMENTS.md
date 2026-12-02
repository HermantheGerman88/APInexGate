# Zahlungen: Stripe + NOWPayments (Prepaid-Guthaben)

Der Payments-Service (`payments/`) verkauft **Guthaben**, keine Abos. Karte läuft
über Stripe, Crypto über NOWPayments — beide parallel, beide schreiben in
dasselbe Ledger in der Postgres-DB (`DATABASE.md`).

```
Dashboard/APInexGate ──POST /api/payments/checkout──▶ payments ──▶ Stripe / NOWPayments
                                                          │
Kunde zahlt ──Webhook (signiert)──────────────────────────▶│
                                                          ▼
                                     orders.paid + credit_ledger.topup → users.balance_cents
```

## 1. Welche Keys wohin

Alle Werte kommen in **`deploy/.env.payments`** (gitignored, Vorlage:
`deploy/.env.payments.example`). Der Service startet nicht, wenn einer fehlt —
das ist Absicht.

| Variable | Wo du sie findest |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe Dashboard → **Developers → API keys** → *Secret key* (`sk_live_…`; zum Testen `sk_test_…`) |
| `STRIPE_WEBHOOK_SECRET` | Stripe Dashboard → **Developers → Webhooks** → dein Endpoint → *Signing secret* (`whsec_…`) |
| `NOWPAYMENTS_API_KEY` | NOWPayments Dashboard → **Store settings → API keys** |
| `NOWPAYMENTS_IPN_SECRET` | NOWPayments Dashboard → **Store settings → IPN secret** |
| `NOWPAYMENTS_EMAIL` / `NOWPAYMENTS_PASSWORD` | dein NOWPayments-Login — der Abgleich holt damit ein JWT (`POST /v1/auth`), ohne das die Liste (`GET /v1/payment/`) nur 401 liefert |
| `PAYMENTS_API_TOKEN` | erzeugst du selbst: `openssl rand -hex 32` — derselbe Wert gehört ins Dashboard-Backend |
| `GATEWAY_API_TOKEN` | erzeugst du selbst: `openssl rand -hex 32` — eigener Token nur für Usage/Balance des Gateways; leer = Endpunkte deaktiviert |
| `DATABASE_URL` | `postgres://apinex_app:<passwort>@db:5432/apinex`; Passwort setzt du einmal in der DB (Schritt 2) |
| `SVIX_API_KEY` | Svix Dashboard → **API Access** → *Create API key*; leer = keine ausgehenden Webhooks (siehe 5c) |
| `SVIX_APP_ID` | Svix Dashboard → **Applications** → deine App → App-ID (`app_…`) |
| `SVIX_SERVER_URL` | Region des Keys: `https://api.eu.svix.com` (EU, Projekt-Default) — falsche Region = 401/403 |

**Stripe-Webhook anlegen** (Developers → Webhooks → *Add endpoint*):

- URL: `https://apinex.bond/api/payments/webhooks/stripe`
- Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `checkout.session.async_payment_failed`, `checkout.session.expired`,
  **`charge.refunded`**, **`charge.dispute.created`**
- Bei einem schon bestehenden Endpoint die beiden letzten Events nachträglich
  aktivieren, sonst kommen Erstattungen nie an.
- Danach das *Signing secret* in `STRIPE_WEBHOOK_SECRET` kopieren.

**NOWPayments**: Die IPN-URL wird pro Invoice mitgeschickt
(`https://apinex.bond/api/payments/webhooks/nowpayments`), du musst im Dashboard
nur das **IPN secret** eintragen. Der Abgleich braucht zusätzlich dein
Login (`NOWPAYMENTS_EMAIL`/`PASSWORD`): daraus holt der Service ein JWT für
`GET /v1/payment/` (im Speicher gecacht, nach genau einem 401 erneuert).
Mit `NOWPAYMENTS_PAY_CURRENCY` (z. B. `btc`)
kannst du die Coin-Auswahl fixieren; ohne Angabe wählt der Kunde.

**Für den Testbetrieb** zuerst `sk_test_…` + das Test-Webhook-Secret nehmen,
Karte `4242 4242 4242 4242`. NOWPayments hat kein Sandbox; dort erst mit kleinem
Betrag live testen.

## 2. Starten

```sh
cp deploy/.env.payments.example deploy/.env.payments
# Werte eintragen (siehe Tabelle)

docker compose -f docker-compose.yml \
               -f deploy/docker-compose.db.yml \
               -f deploy/docker-compose.payments.yml up -d --build
```

Oder in einem Befehl inklusive Health-Check:

```sh
WITH_PAYMENTS=1 ./deploy.sh
```

Das startet Website, Postgres/Adminer und den Payments-Service, wartet auf
`healthy` für alle drei und prüft `/api/payments/health` (Datenbank `up`,
Stripe + NOWPayments aktiv). Fehlt `deploy/.env.payments`, bricht es vor dem
ersten Docker-Aufruf ab.

Einmalig das Passwort der App-Rolle setzen (Adminer → SQL-Befehl, oder psql):

```sql
alter role apinex_app login password 'langes-zufallspasswort';
```

Dasselbe Passwort in `DATABASE_URL` eintragen — Sonderzeichen URL-encodieren.

Status prüfen:

```sh
curl -s http://127.0.0.1:8090/api/payments/health
# {"status":"ok","database":"up","providers":["stripe","nowpayments"]}
```

## 3. Öffentliche Webhook-URLs (Proxy)

> **Dieses Repo:** Der Site-Container (nginx, `deploy/nginx.conf`) reicht
> `/api/payments/*` bereits an `payments:8090` im Compose-Netz weiter — eine
> zusätzliche Proxy-Regel ist hier nicht nötig. Der folgende Caddy-Block ist
> die Referenz für den Cloud-VPS (Details: `deploy/caddy/README.md`).

Der Service ist auf dem Host nur über `127.0.0.1:8090` erreichbar (im
Compose-Netz als `payments:8090`). Ein öffentlicher Proxy muss
`/api/payments/*` davorlegen — auf dem Cloud-VPS **vor** der Website-Regel:

```
apinex.bond, www.apinex.bond {
    handle /api/payments/* {
        reverse_proxy 127.0.0.1:8090 {
            # Overwrite, do not append: a client-supplied X-Forwarded-For must
            # never become the rate-limit key.
            header_up X-Forwarded-For {remote_host}
            header_up X-Real-IP {remote_host}
        }
    }
    handle {
        reverse_proxy 127.0.0.1:8080
    }
}
```

```sh
sudo systemctl reload caddy
curl -s https://apinex.bond/api/payments/health
```

Diese Datei zeigt nur, wie die Regel aussehen **soll**. Ob die geladene
Konfiguration sie wirklich enthält, wie man Edge (Cloudflare) vom Origin
trennt und wie man zurückrollt, steht in
[`deploy/caddy/README.md`](deploy/caddy/README.md); das Diagnose-Skript ist
[`deploy/hosting/health-check.sh`](deploy/hosting/health-check.sh).

## 4. Checkout aufrufen

Nur server-to-server, nie aus dem Browser (der Token gehört nicht ins Frontend) —
für den Kauf im Browser siehe 4b:

```sh
TOKEN='<PAYMENTS_API_TOKEN>'
curl -sS -X POST https://apinex.bond/api/payments/checkout \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"provider":"stripe","email":"kunde@example.com","amount":"10"}'

# {"orderId":"…","provider":"stripe","amountCents":1000,
#  "currency":"EUR","checkoutUrl":"https://checkout.stripe.com/…"}
```

`provider` ist `stripe` oder `nowpayments`; `amount` in Euro (`10`, `10.50`,
`10,50`), alternativ `amountCents: 1000`. Grenzen: `MIN_AMOUNT_CENTS` /
`MAX_AMOUNT_CENTS` (Vorlage 10–500 EUR, Code-Fallback 500 Cent).

Danach: `checkoutUrl` an den Kunden geben (Redirect), Order-Status abfragen:

```sh
curl -sS -H "authorization: Bearer $TOKEN" \
  https://apinex.bond/api/payments/orders/<orderId>
```

## 4b. Kaufseite im Browser (ohne Token)

Die Seite `/credit` (plus `/de/credit`, `/zh/credit`) verkauft Guthaben, ohne
`PAYMENTS_API_TOKEN` auszuliefern. Sie ruft zwei öffentliche Endpunkte auf
derselben Origin auf; der Site-Proxy leitet `/api/payments/*` bereits weiter
(nginx in diesem Repo, Caddy auf dem Cloud-VPS) — es ist keine zusätzliche
Route nötig.

```http
POST /api/payments/public/checkout
{ "provider": "stripe", "email": "kunde@example.com", "amountCents": 2500,
  "clientKey": "6f1c…" }

201 { "orderId": "…", "provider": "stripe", "amountCents": 2500,
      "currency": "EUR", "checkoutUrl": "https://checkout.stripe.com/…",
      "reused": false }
400 { "error": { "code": "amount_out_of_range", "message": "…" } }
429 { "error": { "code": "rate_limited", "message": "…" } }
```

```http
GET /api/payments/public/orders/<orderId>

200 { "orderId": "…", "provider": "stripe", "status": "paid",
      "amountCents": 2500, "currency": "EUR", "paidAt": "…" }
```

Eigenschaften:

- **Kein Token im Browser.** Der Admin-Endpoint bleibt unverändert token-pflichtig;
  die öffentlichen Routen rufen intern denselben `startCheckout` auf.
- **Idempotent.** Der Browser schickt pro Kaufversuch einen `clientKey` (UUID);
  ein Doppelklick oder Retry liefert dieselbe Order und dieselbe `checkoutUrl`
  mit `reused: true` statt einer zweiten Provider-Rechnung. Ohne Schlüssel wird
  eine offene Pending-Order mit gleichem Betrag und gleicher E-Mail innerhalb
  von `CHECKOUT_REUSE_SECONDS` (Default 900, also 15 Minuten) wiederverwendet. Fehlgeschlagene und
  abgelaufene Versuche geben den Schlüssel wieder frei, ein neuer Betrag oder
  eine andere E-Mail werden mit `client_key_conflict` abgelehnt.
- **Schmale Antwort.** `userId`, E-Mail und Guthaben werden nicht ausgeliefert;
  die Order-UUID wirkt als Capability für den eigenen Status.
- **Rate-Limit pro IP** (`PUBLIC_CHECKOUT_PER_MINUTE`, Default 6/min;
  `PUBLIC_STATUS_PER_MINUTE`, Default 120/min). Zwei unabhängige Schutzschichten:
  Caddy **überschreibt** `X-Forwarded-For` mit `header_up … {remote_host}`
  (siehe §3), und der Service liest zusätzlich den **letzten** Eintrag. Ein
  selbst gesetzter erster Eintrag ändert den Schlüssel damit nicht mehr, auch
  wenn die Proxy-Konfiguration einmal angefasst wird. Im Site-Container löst
  nginx die Client-IP per `real_ip` aus Loopback und Docker-Bridge auf und
  hängt sie mit `$proxy_add_x_forwarded_for` an (`deploy/nginx.conf`); ein
  direkter Aufruf auf Port 8080 kann den Header nicht fälschen. Zusätzlich gibt es ein zweites,
  niedrigeres Limit **pro E-Mail** (`PUBLIC_CHECKOUT_PER_EMAIL_PER_MINUTE`,
  Default 3/min), damit verteilte IPs keine Pending-Order-Flut für eine Adresse
  erzeugen. Beide Zähler laufen im Prozess (eine Instanz, wie oben).
- **Rückkehr-URLs** enthalten `{order_id}` in `CHECKOUT_SUCCESS_URL` /
  `CHECKOUT_CANCEL_URL`; der Service ersetzt den Platzhalter nach dem Anlegen der
  Order (Stripe und NOWPayments geben nur ihre eigenen IDs zurück).
- **Kein Kundenkonto nötig.** Das Guthaben landet auf dem Konto mit der
  eingegebenen E-Mail — die Seite ist bewusst minimal, siehe Grenzen.

## 5. Was der Service garantiert

- **Signatur zuerst:** Ohne gültige `Stripe-Signature` (HMAC-SHA256 über
  `t.body`, 5 Minuten Toleranz) bzw. `x-nowpayments-sig` (HMAC-SHA512 über
  deep-sortiertes JSON) wird nichts gebucht — 400, kein DB-Schreibzugriff.
- **Genau einmal:** Jedes Event wird in `payment_events` mit
  `unique (provider, event_id)` protokolliert; Replays liefern `duplicate`.
  Zusätzlich erlaubt das Ledger nur eine `topup`-Buchung pro Bestellung.
- **Betrag aus der DB:** Gutgeschrieben wird immer `orders.amount_cents`, nie
  ein Betrag aus dem Webhook — ein manipulierter Provider-Payload kann das
  Guthaben nicht erhöhen.
- **Nur `finished` zahlt (Crypto):** `waiting`, `confirming`, `confirmed`,
  `sending`, `partially_paid` buchen nichts.
- **Erstattungen automatisch:** `charge.refunded` und `charge.dispute.created`
  (Stripe) sowie `payment_status: refunded` (NOWPayments) setzen die Order auf
  `refunded` (bei Teilrefund bleibt sie `paid`) und buchen genau den Delta-Betrag
  negativ ins Ledger. Stripe meldet `amount_refunded` kumulativ, deshalb
  entstehen bei mehreren Teilrefunds keine Doppelbuchungen; NOWPayments liefert
  keinen Betrag, dort wird die volle Gutschrift zurückgebucht. Mehr als
  `credited_cents` wird nie zurückgebucht (`orders_refunded_within_credited`).
  Ein Refund/Chargeback darf das Guthaben negativ machen (die Leistung war
  schon verbraucht), `usage` und manuelle Korrekturen dürfen das weiterhin
  nicht — einzige Ausnahme ist die automatisch gebuchte Dispute-Fee-Notiz
  (`stripe dispute fee …`, Migration 013). `orders.refunded_at` hält den Zeitpunkt der ersten Gegenbuchung fest.
- **Reihenfolge egal:** Kommt `charge.refunded` vor dem `paid`-Event (Stripe
  liefert Webhooks nicht garantiert in Reihenfolge), wird er nicht als
  `order_not_found` verworfen, sondern in `deferred_refunds` vorgemerkt und beim
  `paid` in derselben Transaktion nachgezogen: die Order wird sofort `refunded`,
  das Guthaben ist nie sichtbar gutgeschrieben und wieder abgezogen. Ein erneut
  zugestelltes `paid` nach einer Erstattung ändert weder Status noch Guthaben
  (`already_credited`) und erzeugt keine zweite `topup`-Zeile. Offene
  Vormerkungen stehen in `admin_deferred_refunds` (mit Alter und Ziel) und
  werden vom Ledger-Check nach drei Tagen gemeldet. Aufräumen:
  `npm run deferred -- close [--days N] [--include-unmapped]` schließt Zeilen,
  deren Order `expired`/`failed` ist, als `resolution = 'abandoned'` — nie
  gelöscht, immer prüfbar. `--dry-run` zeigt erst, was geschlossen würde.
- **Fehler sichtbar:** Scheitert die Provider-API, wird die Order `failed`
  (in Adminer sichtbar) und der Aufruf antwortet 502.

## 5b. Verbrauch und Balance-Gate

Zwei interne Endpunkte schließen den Kreis. Beide hängen an `GATEWAY_API_TOKEN`
(nicht am Dashboard-Token) und antworten ohne gesetzten Token mit `503`.

```http
POST /api/payments/internal/usage
{ "events": [
    { "requestId": "req_01H…", "email": "kunde@example.com", "model": "gpt-6-luna",
      "amountCents": 12, "inputTokens": 800, "outputTokens": 120 }
  ] }

200 { "accepted": 1, "duplicates": 0, "billedCents": 12, "unbilledCents": 0 }
```

```http
GET /api/payments/internal/balance?email=kunde@example.com      (oder ?userId=<uuid>)

200 { "userId": "…", "balanceCents": 1234, "currency": "EUR",
      "blocked": false, "lowBalance": false, "known": true,
      "topUpUrl": "https://apinex.bond/credit" }
200 { "userId": null, "balanceCents": 0, "currency": "EUR",
      "blocked": true, "lowBalance": false, "known": false,
      "topUpUrl": "https://apinex.bond/credit" }   # unbekanntes Konto
```

Regeln:

- **Idempotent pro `requestId`, global.** Ein Retry desselben Batches bucht
  nichts doppelt — der Gateway muss bei Wiederholungen dieselbe `requestId`
  senden, und zwar eine **global eindeutige** (UUID/ULID, nie ein Zähler, der
  nach einem Restart wieder bei 1 beginnt). Die DB erzwingt das mit
  `usage_events_request_id_key`. Die Ledger-Zeile entsteht erst, nachdem das
  Event wirklich eingefügt wurde (kein `ON CONFLICT` auf dem Ledger).
  Antwort-Felder: `accepted`, `duplicates` — plus `conflicts` (gleiche ID,
  anderer Betrag: erste Buchung bleibt, Retry wird nur gezählt; `healed`
  bleibt 0 und existiert nur für den Gateway-Vertrag). Eine vorhandene
  Zeile wird nie nachgebucht — first-wins, auch ohne Abschluss-Vermerk
  (der nur dokumentiert, kein Retry-Auslöser ist). Fertig gebuchte
  Null-Beträge werden auch nach einer Aufladung nicht nachbelastet.
- **Gate-Name aus der Config:** `GATEWAY_NAME` (Default `apinexgate`) bestimmt
  den Namensraum. Ein `gateway`-Feld im Body wird ignoriert, damit ein Tippfehler
  oder eine Umbenennung im Gateway nicht jede Buchung verdoppelt.
- **Nie im Minus:** gebucht wird `min(amountCents, balance)`; der Rest steht als
  `unbilled_cents` in `usage_events` und `admin_usage`. `usage` bringt den Saldo
  auf 0, nicht darunter.
- **Konten entstehen bei Bedarf**, damit keine Usage verloren geht (Saldo 0 →
  alles unbilled).
- **Sperre:** `blocked = balanceCents <= -BALANCE_GRACE_CENTS` (Default 0, also
  gesperrt bei 0). `lowBalance` unter `LOW_BALANCE_CENTS` (Default 500) für
  Hinweise und Mails.
- **Unbekannte Konten sind gesperrt:** keine 404, sondern `blocked: true`,
  `known: false`, Saldo 0. Ein Gateway, das 404 als „nicht prüfbar" durchlässt,
  kann neue Nutzer so nicht gratis bedienen.
- **Falls doch 404:** antwortet eine ältere Instanz oder ein Proxy mit 404,
  gilt das als Saldo 0 und damit gesperrt. Kein Zweig darf 404 als „nicht
  prüfbar, also durchlassen" lesen.
- **Kostenlose Modelle laufen nicht über das Gate:** Modelle mit Preis 0
  überspringen die Prüfung — sonst würde Saldo 0 das Free-Tier sperren. Das Gate
  kennt keine Modellpreise, die Entscheidung liegt beim Gateway.
- **Ausfall heißt geschlossen:** Antwortet der Payments-Service nicht (503,
  Timeout, Netzfehler), sind kostenpflichtige Modelle zu sperren; nur Modelle
  mit Preis 0 laufen weiter. Ein Ausfall darf kein unbegrenztes Guthaben
  erzeugen — der Gateway-Hook unten behandelt `gate === null` deshalb wie
  `blocked`.
- Batch max. `USAGE_MAX_BATCH` (Default 200), Body 1 MiB; `amountCents` max.
  10.000 € pro Event als Schutz vor Gateway-Bugs. Konten werden vor dem Sperren
  nach `user_id` sortiert, damit zwei überlappende Batches nicht deadlocken.
- `apiKeyId` wird **nicht** angenommen, solange es kein Budget pro Schlüssel
  gibt; die Spalte in `usage_events` bleibt aus historischen Gründen leer.
- Den Saldo gatewayseitig ~30 s cachen; nach einer Aufladung ist die Sperre dann
  höchstens 30 s alt.

Der Gateway-Hook sieht so aus (Pseudocode, im Gateway — nicht in diesem Repo):

```js
const gate = await fetch(`${PAYMENTS}/api/payments/internal/balance?email=${encodeURIComponent(user.email)}`, {
  headers: { authorization: `Bearer ${GATEWAY_API_TOKEN}` },
}).then((r) => (r.ok ? r.json() : null))

// Fail closed: no answer at all, an unknown account or no credit all block the
// paid request. Free models (amountCents 0) skip the gate entirely.
if (!gate || gate.blocked || gate.known === false) {
  return res.status(402).json({ error: 'insufficient_credit', topUpUrl: gate?.topUpUrl ?? TOP_UP_URL })
}

// … Anfrage ausführen, Kosten aus Tokens × Preis berechnen …

await fetch(`${PAYMENTS}/api/payments/internal/usage`, {
  method: 'POST',
  headers: { authorization: `Bearer ${GATEWAY_API_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify({ events: [{ requestId, email: user.email, model, amountCents }] }),
})
```

Ohne diesen Hook bucht der Service nichts — das Guthaben bleibt unangetastet.

## 5c. Ausgehende Webhooks an Kunden (Svix)

Kunden-Endpunkte bekommen die Geld-Events als **signierte** Webhooks nach dem
[Standard-Webhooks-Spec](https://www.standardwebhooks.com/). Signatur, Retries
und das Zustell-Protokoll macht Svix — der Service schickt pro Event genau eine
Nachricht über `svix.message.create` (`payments/src/webhooks.mjs`).

| Event | Wann | Payload (Auszug) |
| --- | --- | --- |
| `order.paid` | Order bezahlt, Guthaben gebucht | `orderId`, `amountCents`, `currency`, `provider`, `providerPaymentId`, `balanceCents` |
| `payment.refunded` | (Teil-)Refund gebucht | `orderId`, `refundedCents`, `orderStatus` |
| `payment.disputed` | Chargeback bucht ab | `orderId`, `refundedCents` |
| `payment.reinstated` | Dispute gewonnen | `orderId`, `refundedCents` |
| `payment.refund_pending` | Refund vor der Zahlung, vorgemerkt | `orderId` |

Nur **angewandte** Ergebnisse werden gesendet: `duplicate`, `already_paid`,
`unpaid`, `order_not_found` und `provider_mismatch` erzeugen keine Nachricht.
Der Payload enthält bewusst **keine E-Mail-Adresse** — nur Order-, Payment- und
Event-IDs plus Beträge. `eventId` ist `provider-eventId`, damit Svix Replays
dedupliziert.

Development-Stand 02.12.2026: App `APInexGate` und alle 5 Typen vorhanden — `order.paid`, `payment.refunded`, `payment.disputed`, `payment.reinstated`, `payment.refund_pending`. Eine Test-Nachricht wurde gesendet und per API read-back bestätigt (0 Endpunkte, keine Kunden-Zustellung).

Einrichtung (Schritt für Schritt: `SVIX-SETUP.md`): `node payments/scripts/svix-provision.mjs --apply` legt App und Typen idempotent an und schreibt `deploy/.env.svix` (gitignored). Kunden-Endpunkt im Svix-Dashboard eintragen (Svix zeigt das Signing-Secret `whsec_…`). Der Compose-Service lädt `.env.svix` zusätzlich zu `deploy/.env.payments`, danach `payments` neu starten.
Ist `SVIX_API_KEY` leer, ist das Feature aus: Zahlungen und Ledger laufen
unverändert weiter, es gehen nur keine Kunden-Webhooks raus. Ein fehlendes
`SVIX_APP_ID` bei gesetztem Key bricht den Start ab (statt erst beim ersten
Event zu scheitern). Ein fehlgeschlagener Svix-Aufruf wird geloggt
(`svix_send_failed`, interner Ops-Ping siehe `DISCORD-OPS-SETUP.md`) und beeinflusst die Buchung nicht — Wiederholung ist
Aufgabe von Svix, nicht des Providers. Fail-open ist dabei Vertrag, kein Provisorium: `send()` darf nie werfen — `payments/test/webhooks.test.mjs` hängt daran.

## 6. Grenzen (bewusst)

| Betrag | Wert | Quelle |
|---|---|---|
| Stripe-Abnahme | genau 10,00 € | `VPS-ABNAHME.md` Block 3 |
| NOWPayments-Abnahme | max. 10 € Gegenwert inkl. Gebühr (z. B. LTC/TRX, Minimum live per `/min-amount`) | K7 + Block 4 |
| Checkout-Spanne | 10–500 € (`MIN/MAX_AMOUNT_CENTS`, Vorlage 1000/50000 Cent, Code-Fallback 500) | `config.mjs` + Vorlage |
| Gateway-Event | max. 10.000 € pro Event | Gateway-Hook oben |

- **Keine Abos, keine Rechnungen.** Die Kaufseite verkauft nur Prepaid-Guthaben.
  Sie ordnet die Zahlung der eingegebenen E-Mail zu, ohne Login — die
  Kontoinhaberschaft wird dabei nicht bewiesen (siehe 4b).
- **Automatisch erstattet wird nichts:** Der Service *bucht* nur, was Stripe
  meldet. Geld zurück schickst ausschließlich du im Stripe-Dashboard (Refund)
  oder die Bank (Chargeback) — bewusst keine Automatik, die ohne Kontrolle
  auszahlt.
- **Gewonnene Disputes** (`charge.dispute.funds_reinstated`) bucht der Service
  automatisch zurück: `created` + `funds_withdrawn` belasten genau einmal,
  `funds_reinstated` schreibt genau einmal gut (nie mehr, als umgebucht ist).
  `charge.dispute.closed` ändert kein Geld und wird ignoriert. Handarbeit
  (`admin_adjust_credit`) bleibt nur für Fälle, die Stripe nie meldet.
- **NOWPayments erstattet nur vollständig:** Der `refunded`-IPN enthält keinen
  Betrag und NOWPayments erstattet die Zahlung als Ganzes; Teil-Erstattungen
  bleiben manuell. Chargebacks gibt es bei Krypto nicht (Zahlungen sind final) —
  dafür greift die Stripe-Logik.
- **Usage hängt am Gateway-Hook:** Ohne Aufruf von
  `/api/payments/internal/usage` bleibt das Guthaben unangetastet; die Sperre
  kann nur so gut sein wie die Abfrage davor. `amountCents` berechnet der
  Gateway (vertrauenswürdig, pro Event auf 10.000 € gedeckelt) — eine Preisliste
  im Payments-Service gibt es bewusst nicht.
- **Rate-Limit nur pro Prozess:** der Token-Endpoint ist unlimitiert (der Token
  genügt), der öffentliche Kauf-Endpoint zählt pro IP im Speicher. Mehrere
  Instanzen bräuchten einen gemeinsamen Zähler (Redis).
- **Webhooks brauchen HTTPS** und eine öffentlich erreichbare URL; Stripe
  wiederholt Zustellungen, NOWPayments ebenfalls — Replays sind abgesichert.

## 6b. Ledger-Konsistenz-Check (Cron)

`payments/scripts/ledger-check.mjs` prüft in einer Read-Only-Transaktion
(`repeatable read`), damit eine Zahlung während des Laufs keinen falschen
Befund erzeugt:

- `users.balance_cents` gegen `sum(credit_ledger.delta_cents)` je Konto
- Orders mit `credited_cents > 0` ohne passende `topup`-Zeile
- `refunded_cents > credited_cents`
- negative Salden, getrennt in „neu" und „bekannt" (Zustandsdatei)
- Erstattungen in `deferred_refunds`, die seit `--deferred-days` (Default 3)
  auf eine Zahlung warten
- ungedeckter Verbrauch (`usage_events.unbilled_cents > 0`) je Konto, mit
  Summe; Konten, deren ältester offener Verbrauch seit `--unbilled-days`
  (Default 3) ungedeckt ist, sind Befunde

Exit-Codes: `0` konsistent, `1` Befunde, `2` nicht ausführbar (Env/DB).
`--json` liefert die Befunde maschinenlesbar, `--fail-on-negative` alarmiert
auch bei bekannten Minus-Salden.

`--deferred-days N` setzt die Schwelle für Erstattungen ohne Zahlung
(Default 3), `--unbilled-days N` die für ungedeckten Verbrauch (Default 3). Die offenen lassen sich mit `npm run deferred -- list` ansehen
und mit `npm run deferred -- close --days 7 [--include-unmapped]` schließen —
beides auch per Cron einhängbar wie der Ledger-Check.

Für die Adminer-Maske gibt es zwei Sichten:

- `admin_deferred_refunds` — jede offene Vormerkung mit `age_hours`, Betrag,
  Bestellstatus, E-Mail und Payment-Intent.
- `admin_deferred_refunds_summary` — `open_count`, `oldest_age_hours` und
  `over_1_day` / `over_3_days` / `over_7_days` in einer Zeile.

Auf dem VPS, mit laufendem Compose-Stack:

```sh
# einmalig: Ablage für den Zustand (welche Negativsalden sind bekannt).
# uid 1000 = `node` im Image — sonst schreibt ledger-check nichts und der
# Watchdog kann die Heartbeats nicht lesen (beide laufen im Container).
sudo install -d -o 1000 -g 1000 -m 700 /var/lib/apinex

# Testlauf von Hand
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
  -f deploy/docker-compose.payments.yml run --rm \
  -v /var/lib/apinex:/state \
  payments node scripts/ledger-check.mjs --state /state/ledger-check.json
```

Cron-Datei ist `deploy/cron/apinex-payments` im Repo — sie enthält den
Ledger-Check (alle 15 Min.) und das Deferred-Cleanup (täglich 4:30 Uhr,
`close --days 7`, löscht nichts). Auf dem VPS einhängen:

```sh
sudo install -d -o 1000 -g 1000 -m 700 /var/lib/apinex
sudo install -m 600 deploy/cron/apinex-payments /etc/cron.d/apinex-payments
# MAILTO in der Datei anpassen, dann Testläufe von Hand (oben)
```

`run --rm` startet einen frischen Container mit `deploy/.env.payments` (also
`DATABASE_URL`) und hängt am `db`-Service. Bei Exit 1 schickt Cron eine Mail;
für echtes Alerting den Exit-Code an den Monitor hängen, z. B.
`... || curl -fsS -m 10 https://monitor.example/ping/ledger-fail`.

### Cron-Mail über SMTP-Relay (msmtp)

Cron mailt nur bei Ausgabe — aber ohne MTA auf dem VPS kommt gar nichts an.
Die Vorlage `deploy/msmtp/msmtprc.example` konfiguriert msmtp als
sendmail-Ersatz über ein externes Relay (Port 587, STARTTLS). Das Passwort
liegt separat in `/etc/msmtp/password` (root-only, 600), nie in der Config.
Relay-Platzhalter (`smtp.example.com`, `relay@example.com`, `cron@example.com`) ersetzen; `MAILTO` in `deploy/cron/apinex-*` steht bereits auf `Herxxmann@protonmail.com`.

```sh
# 1. Installieren
sudo apt install -y msmtp msmtp-mta ca-certificates
sudo install -d -m 700 /etc/msmtp
sudo install -m 600 deploy/msmtp/msmtprc.example /etc/msmtp/msmtprc
sudoedit /etc/msmtp/msmtprc   # host/user/from-Platzhalter ersetzen

# 2. Relay-Passwort separat ablegen (root-only, kein Klartext in der Config)
printf '%s' '<smtp-passwort>' | sudo tee /etc/msmtp/password > /dev/null
sudo chmod 600 /etc/msmtp/msmtprc /etc/msmtp/password
sudo chown root:root /etc/msmtp/msmtprc /etc/msmtp/password

# 3. Test: Relay-Zustellung
echo -e 'Subject: apinex cron-mail test\n\nmsmtp-Relay ok' | msmtp Herxxmann@protonmail.com
tail -5 /var/log/msmtp.log

# 4. Test: Cron-Pfad (sendmail-Symlink, den Cron nutzt)
echo -e 'Subject: apinex cron-mail test\n\n Cron-Pfad ok' | /usr/sbin/sendmail Herxxmann@protonmail.com
```

Erwartung: beide Mails kommen an, `/var/log/msmtp.log` zeigt `sent`. Kommt
nichts, zuerst `/var/log/msmtp.log` und `msmtp --debug` prüfen (Auth/TLS/
Relay-Rechte), dann erst Cron verdächtigen — Cron selbst mailt nur, was die
Jobs auf stdout/stderr ausgeben.

Nach dem ersten Lauf kennt die Zustandsdatei die bestehenden Negativsalden;
ab dann alarmieren nur neue. Geht `/var/lib/apinex` verloren, gelten beim
nächsten Lauf alle als neu — eine einmalige Mail, kein Datenproblem.

## 6c. Provider-Abgleich (Cron)

`payments/scripts/provider-reconcile.mjs` vergleicht lokale Orders mit den
Listen beider Provider (Stripe Checkout-Sessions, NOWPayments-Zahlungen)
und mit dem Ledger, und meldet abweichende Stände sowie fehlende Webhooks
(`missing_webhook`, `state_diverged`, `amount_mismatch`, `provider_only`,
`local_only`) plus fehlende Buchungen (`ledger_topup_mismatch`,
`ledger_refund_mismatch` — Provider und Order stimmen, aber das Geld hat das
Wallet nie erreicht oder ohne Gegenbuchung verlassen).
Exit-Codes wie beim Ledger-Check: `0` keine Abweichung, `1` Befunde,
`2` nicht ausführbar. Nur lesend in der DB.

Stripe-Sonderfall: Eine erstattete Session bleibt in der Session-Liste
`paid` stehen — verpasste Refund-Webhooks wären unsichtbar. Darum fragt der
Abgleich zusätzlich `GET /v1/refunds` im selben Fenster ab und meldet jede
Session mit Refund als `refunded` (gilt auch für Teilrefunds; lokal ist der
Stand binär, der Befund landet zur Prüfung bei Ops). Der Stripe-Key braucht
dafür Lesezugriff auf Refunds, sonst bricht der Job mit Exit 2 ab statt blind
zu laufen. NOWPayments meldet `refunded` bereits in der Zahlungsliste.

```sh
# Testlauf von Hand (braucht DATABASE_URL + beide Provider-Keys aus deploy/.env.payments)
npm run reconcile -- --since-days 7 --limit 100
npm run reconcile -- --json --provider stripe   # nur Stripe, maschinenlesbar
```

Cron (`deploy/cron/apinex-payments`): einmal täglich über die letzten
7 Tage (`--since-days 7`), weil der Ledger-Check (alle 15 Min.) die
schnellen Fehler bereits fängt. Pending Orders ohne Provider-Eintrag
erscheinen als Hinweis ohne Alarm; alles andere failt mit Exit 1:

```
20 4 * * * root cd /opt/apinex && docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml run --rm payments node scripts/provider-reconcile.mjs --since-days 7 >> /var/log/apinex-reconcile.log 2>&1
```

Hinweis: `--limit` muss das Volumen im Fenster abdecken — sonst erscheinen
bezahlte Orders fälschlich als `local_only`. Der Report weist darauf hin.

### Pending-Reaper (`reap-pending.mjs`, nur von Hand)

`payments/scripts/reap-pending.mjs` schließt verwaiste Pending-Orders:
nur `pending`, älter als `--days` (Default 7), `credited_cents` 0 — und nur,
wenn der Provider die Session positiv als `expired`/`failed` bestätigt
(derselbe Listen-Abgleich wie §6c, `--since-days` muss `--days` abdecken).
Provider-`paid`/`refunded` wird **nie** überschrieben: Das ist ein fehlender
Webhook, die Order bleibt `pending` für den Reconcile, der Lauf meldet sie
mit Exit 1 zur Prüfung. Ohne Provider-Eintrag oder noch `pending` beim
Provider ebenfalls Skip — ein zu kleines Fenster erzeugt nur Skips, nie
falsche Closes. `close` stempelt `expired` (nie gelöscht); das SQL-Update
trifft nur noch-`pending`-Zeilen, selbst wenn die Zahlung zwischen Prüfung
und Stempel einging. Kein Cron-Wiring: Jeder Close-Lauf wird von Hand
reviewt, nie blind.

```sh
# Nur lesend bzw. Dry-run (braucht DATABASE_URL + Provider-Keys):
node payments/scripts/reap-pending.mjs list --days 7
node payments/scripts/reap-pending.mjs close --days 7 --dry-run
# Echter Lauf (schreibt ausschließlich 'expired'-Stempel):
node payments/scripts/reap-pending.mjs close --days 7
```

## 6d. Metrics für Prometheus (`/api/payments/metrics`)

Unauthentifiziert wie `/health`, nur Aggregate (keine E-Mails, keine
Order-Details). Zähler sind prozesslokal (Reset bei Neustart, Raten bleiben
aussagekräftig), Gauges kommen live aus der DB:

- `apinex_payments_checkout_total{provider,outcome}` (`created`/`reused`/`failed`)
- `apinex_payments_webhook_total{provider,result}` (`paid`, `duplicate`, `rejected`, …)
- `apinex_payments_usage_clamped_total{gateway}` (Batches, in denen das Clamping griff)
- `apinex_payments_ops_alert_failed_total{reason}` (`rate_limited`/`http_error`/
  `network`/`timeout`, auch mit 0 als Basislinie) — interne Discord-Ops-Alerts,
  die nicht ankamen. Ein 429 wird genau einmal nach `retry_after` wiederholt
  (Wartezeit max. 2 s), alles andere nicht: blinde Alarm-Pfade sollen auf dem
  Scrape sichtbar sein, nicht nur im Log stehen.
- `apinex_payments_pending_orders_old` (pending älter als 10 Min.)
- `apinex_payments_unbilled_cents`, `apinex_payments_deferred_refunds_open`
- `apinex_payments_schema_pending_migrations`, `apinex_payments_schema_drifted_migrations`
  (Migrationen in `deploy/db` ohne Eintrag in `schema_migrations` bzw. nach dem
  Einspielen geänderte Dateien; darauf feuern `PaymentsSchemaSkew` und
  `PaymentsSchemaDrift`). Das Image bringt `deploy/db` mit — beide Gauges lesen
  dasselbe Verzeichnis wie der Boot-Check.

Scrape-Job `payments` und sieben Regeln (`PaymentsDown`, `PaymentsCheckoutFailing`,
`PaymentsUsageClamped`, `PaymentsOrdersStuckPending`, `PaymentsDeferredRefundsStale`,
`PaymentsSchemaSkew`, `PaymentsSchemaDrift`) stehen in
`deploy/prometheus.yml` / `deploy/alert-rules.yml`. Das Monitoring-Overlay
überwacht nur, was im selben Stack läuft: ohne Payments-Overlay hat
`job="payments"` kein Ziel und `PaymentsDown` feuert nach zwei Minuten. Die
Alarme gehen per Alertmanager als Mail raus (`deploy/alertmanager/README.md`).

## 6e. Incident-Runbook Geld-Fälle

Grundsätze zuerst: **nur lesen, dann entscheiden, dann gezielt handeln.** Alle
Queries unten sind read-only (`SELECT`). Der Ledger ist append-only — nie
`UPDATE`/`DELETE` auf `credit_ledger` oder `users.balance_cents` (der Trigger
pflegt den Saldo; Hand-Edit ist die häufigste Ursache für Fall 2). Korrekturen
immer als **neue Gegenbuchung** (`admin_adjust_credit`, Reason
`manual_adjustment`, sprechende `note`). Und: `funds_reinstated` schreibt
seit der Automatik selbst gut — ein manuelles `admin_adjust_credit` danach
wäre eine **Doppelbuchung**.

VPS-Muster für alle Queries (DB-Zugang wie in `DATABASE.md` §6):

```sh
DB='docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml exec -T db sh -c'
$DB 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "<QUERY>"'
```

### Fall 1: Doppelbuchung vermutet (zu viel Guthaben, zwei Gutschriften?)

Alarme: Kundenmeldung, `apinex_payments_webhook_total{result="duplicate"}`
springt, Ledger-Check meldet `orderCreditMismatch`.

```sql
-- Zwei Topups pro Order? Erwartet: keine Zeile (Unique-Index
-- credit_ledger_topup_once schuetzt, Replays prallen am Event-Constraint ab).
select order_id, count(*), sum(delta_cents) from credit_ledger
 where reason = 'topup' group by order_id having count(*) > 1;
-- Alle Buchungen einer Order in Reihenfolge (gesund z. B. [1000,-1000,1000]
-- nach gewonnenem Disput: created + withdrawn + reinstated).
select id, reason, delta_cents, balance_after_cents, note, created_at
  from credit_ledger where order_id = '<uuid>' order by id;
-- Webhook-Spuren dazu: ein Replay erzeugt KEINE zweite Ledger-Zeile.
select provider, event_id, event_type, received_at from payment_events
 where order_id = '<uuid>' order by received_at;
```

Nächste Schritte: Liegt wirklich eine Doppelbuchung vor (Query 1 nicht leer
oder Topup-Summe ≠ `credited_cents`), Order-ID + alle drei Ausgaben sichern
und eskalieren. Korrektur ausschließlich als Gegenbuchung mit `note` (Fall-
Vermerk), niemals Zeilen löschen — sonst bricht die Audit-Kette.

### Fall 2: Ledger ungleich Bilanz (`balanceMismatch` im Ledger-Check)

Alarme: Ledger-Check Exit 1 mit `balanceMismatch`-Befund (Cron-Mail alle
15 Min.).

```sql
-- Dieselbe Query wie der Check: Saldo vs. Summe der Buchungen je Konto.
select u.id, u.email, u.balance_cents::bigint as balance_cents,
       coalesce(sum(l.delta_cents), 0)::bigint as ledger_cents
  from users u left join credit_ledger l on l.user_id = u.id
 group by u.id, u.email, u.balance_cents
 having u.balance_cents <> coalesce(sum(l.delta_cents), 0)
 order by abs(u.balance_cents - coalesce(sum(l.delta_cents), 0)) desc;
-- Neueste Buchungen des Kontos: Luecke oder Sprung eingrenzen.
select id, order_id, reason, delta_cents, balance_after_cents, note, created_at
  from credit_ledger where user_id = '<uuid>' order by id desc limit 20;
```

Nächste Schritte: Der Trigger schreibt jede Buchung über den Ledger — ein
Mismatch heißt fast immer **Hand-Edit am Saldo** (Adminer) oder eine
umgangene Buchungsfunktion. Klären, was geändert wurde und warum (der Akteur
steht nirgends — es gibt kein Audit-Log), dann die Differenz als
`manual_adjust_credit` mit Verweis auf den Befund einbuchen.
Danach Ledger-Check von Hand erneut laufen lassen; erst bei Exit 0 schließen.

### Fall 3: Refund hängt (Kunde wartet auf Geld, Vormerkung altert)

Alarme: Ledger-Check `staleDeferredRefunds` (> `--deferred-days`, Default 3),
`PaymentsDeferredRefundsStale` (> 3 Tage), Kundenmeldung.

```sql
-- Stand der Order: bezahlt? wie viel umgebucht? wann?
select id, status, credited_cents, refunded_cents, refunded_at, provider_payment_id
  from orders where id = '<uuid>';
-- Offene Vormerkungen (Adminer-Sicht geht auch: admin_deferred_refunds).
select id, provider, event_type, order_id, provider_payment_id,
       refund_total_cents, created_at from deferred_refunds
 where applied_at is null order by created_at;
-- Kam der Webhook ueberhaupt an?
select provider, event_id, event_type, received_at from payment_events
 where order_id = '<uuid>' order by received_at;
```

Nächste Schritte: **Der Service zahlt nie selbst aus** (§6 Grenzen) — Geld
zurück geht nur über Stripe-Dashboard (Refund) oder Bank (Chargeback).
`deferred`-Zeilen nur nach Regel schließen (`npm run deferred -- close
--days 7`, nie löschen, nie von Hand auf `applied` setzen). Fehlt der
Webhook, im Provider-Dashboard Deliveries/IPN-Log prüfen (Signatur? Proxy-Pfad — `deploy/nginx.conf` bzw. Caddy auf dem Cloud-VPS, `VPS-ABNAHME.md` Block 2?); kommt er nie, Reconcile-Befund (`missing_webhook`) als Beleg nehmen.

### Fall 4: Drift-Alarm (Migration geändert, `migrate --dry-run` Exit 1)

Alarme: Tages-Cron `apinex-migrate` mailt sofort, `PaymentsSchemaDrift`
feuert, Watchdog eskaliert über ausbleibenden Heartbeat.

```sh
# Welche Datei driftet (dry-run aendert nichts):
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
  -f deploy/docker-compose.payments.yml run --rm payments \
  node scripts/migrate.mjs --dry-run --json
```
```sql
-- Eingespielter Stand zum Vergleich:
select version, checksum, applied_at from schema_migrations order by version;
```

Nächste Schritte: **Stopp — nichts einspielen** (der Runner wendet bei Drift
bewusst nichts an). Datei per `git diff`/`git log` gegen den eingespielten
Stand prüfen: Datei per `sha256sum` gegen `schema_migrations` halten, Herkunft per `git log`. War die Änderung beabsichtigt, gehört sie in eine **neue** Migration `NNN+1` (Regeln §6a: nur additiv, replay-safe, Replay-Test) — History wird nie umgeschrieben. Offene (`pending`) Migrationen sind dagegen normal und kein Drift: die spielt `migrate` scharf ein.

### Fall 5: Dispute (Chargeback mit Antwortfrist)

Alarme: Cron `dispute-watch --new-only` mailt sofort bei neuer Abbuchung,
Tageslauf mailt offene Disputes mit Frist (`DRINGEND` ab 3 Tagen Rest).
Verlorene stehen nur zur Info drin — kein Alarm, keine Frist mehr.

```sql
-- Offene Disputes: abgebucht, weder zurückgebucht noch geschlossen.
select o.id, u.email, o.amount_cents, o.provider_payment_id
  from orders o join users u on u.id = o.user_id
 where o.id in (select order_id from credit_ledger where reason = 'chargeback')
   and not exists (select 1 from payment_events
                    where event_type = 'charge.dispute.closed'
                      and payload->'data'->'object'->>'payment_intent' = o.provider_payment_id);
-- Kam der Webhook überhaupt an (created/withdrawn/reinstated/closed)?
select event_type, received_at from payment_events
 where payload->'data'->'object'->>'payment_intent' = '<payment_intent>'
 order by received_at;
```

Nächste Schritte: **Frist zuerst** — Beweise im Stripe-Dashboard einreichen
(Dispute öffnen, `evidence_details.due_by` beachten), nicht erst den Ledger
analysieren; verpasst heißt verloren. Gewonnene Disputes bucht der Service
selbst zurück (`funds_reinstated`), verlorene bleiben als Chargeback stehen
— nie von Hand gegenbuchen. Die 20-€-Dispute-Fee (DE) steht in keinem Webhook
und wird deshalb automatisch als eigene Ledger-Zeile gebucht (`manual_adjustment`,
Notiz `stripe dispute fee …`, `STRIPE_DISPUTE_FEE_CENTS`, 0 schaltet ab): Der
Ledger zeigt den vollen Schaden (10 € Gutschrift + 20 € Fee), das Svix-`payment.disputed`
enthält weiter nur den umgekehrten Betrag. Gewonnene Disputes behalten die Fee-Zeile. Danach Ursache klären und prüfen, ob derselbe
Kunde erneut lädt (Wiederholung = Betrugsindiz, siehe Follow-up-Liste).

## 6f. Secret-Rotation ohne Downtime

Alle Secrets liest der Service **einmal beim Start** aus `deploy/.env.*`
(`src/config.mjs`, Compose-`env_file`) — Rotation heißt immer: neuen Wert
bereitstellen, `.env` ändern, Container neu starten (Sekunden). Es gibt
kein Hot-Reload und keine Doppel-Keys im Service. Die kurzen Fenster dazwischen
sind abgedeckt: Stripe stellt fehlgeschlagene Webhooks automatisch wieder zu,
NOWPayments wiederholt IPNs (Anzahl im Dashboard einstellbar), und der
tägliche Reconcile meldet Lücken laut (Exit 2 bei Auth-Fehlern) statt blind
weiterzulaufen.

Reihenfolge je Secret (nie zwei Seiten gleichzeitig umstellen):

- **Stripe-Webhook-Secret** (`STRIPE_WEBHOOK_SECRET`): Wert in
  `deploy/.env.payments` eintragen, **dann** im Dashboard rotieren
  (Developers → Webhooks → Reveal/Roll), **sofort** `docker compose … up -d
  payments`. Fenster (Sekunden): Signaturfehler → Stripe liefert erneut.
  Danach: Test-Webhook aus dem Dashboard schicken, `docker logs payments`
  auf `webhook_applied` prüfen.
- **Stripe-Secret-Key** (`STRIPE_SECRET_KEY`): im Dashboard rollen, `.env`
anpassen, `payments` neu starten, Health prüfen
  (`/api/payments/health` meldet `stripe` aktiv). Zwischen Roll und Restart
  schlagen nur neue Checkouts/Listenaufrufe fehl — Webhooks verifizieren
  weiter, Reconcile holt Verpasstes nach.
- **NOWPayments-Zugang** (API-Key, IPN-Secret, Login-Passwort): im Dashboard
  ändern, alle drei Werte in `.env` übernehmen, `payments` neu starten —
  der Restart leert den JWT-Cache, danach läuft alles mit den neuen Daten.
  Wer den Restart vergisst, sieht beim nächsten Reconcile Exit 2 (Cache
  abgelaufen, Refresh mit altem Passwort schlägt fehl) statt stiller
  Blindheit. Danach `npm run reconcile -- --provider nowpayments
  --since-days 2` von Hand.
- **DB-Passwörter** (`POSTGRES_*` in `deploy/.env.db`, App-Rolle in
  `DATABASE_URL`): `ALTER USER apinex WITH PASSWORD '…'` bzw.
  `ALTER ROLE apinex_app WITH PASSWORD '…'` (`DATABASE.md` §8), `.env`
anpassen, betroffene Container neu starten (`db` bzw. `payments`). Kurz
  ist die DB weg — Cron-Jobs dieser Minute failen laut, Watchdog toleriert
  das (26-h-Fenster). Danach Health (`"database":"up"`) + `migrate
  --dry-run` (Exit 0).
- **Eigene Tokens** (`PAYMENTS_API_TOKEN`, `GATEWAY_API_TOKEN`): selbst erzeugt
  (`openssl rand -hex 32`), der Service kennt genau einen. Reihenfolge:
  erst Service (`.env` + Restart), **dann sofort** alle Clients
  (Dashboard-Backend, Gateway). Fenster in Minuten halten, außerhalb der
  Hauptnutzung rotieren — die öffentliche Kaufseite braucht keinen Token
  und läuft ungestört weiter.

Nach jeder Rotation: Health-Endpoint (beide Provider `aktiv`, DB `up`),
den betroffenen Pfad von Hand auslösen (Checkout 201, Test-Webhook,
Reconcile-Exit 0) und den nächsten Cron-Lauf prüfen (Heartbeat frisch,
keine ALARM-Mail). Schlägt etwas fehl, grenzt die Meldung ein, welcher
der drei Schritte es war (Wert, Datei, Restart) — zurückrollen heißt:
alten Wert aus dem Offline-Backup der `.env`-Datei wiederherstellen
(`BETRIEBSHANDBUCH.md` §8 Schritt 0/5).

**Key-Aging-Inventar** (gegen das stille Altern — ein Secret ohne
Fälligkeit rotiert nie; Intervalle sind Vorschläge, Anlass-Rotation
— Verdacht, Wechsel, Leak — gilt immer sofort):

| Secret | Ablage (+ Gegenseite) | Intervall | Zuletzt rotiert | Fällig |
|---|---|---|---|---|
| `STRIPE_SECRET_KEY` | `.env.payments` + Stripe-Dashboard | 12 Monate | offen | offen |
| `STRIPE_WEBHOOK_SECRET` | `.env.payments` + Stripe-Dashboard | 12 Monate (mit Key-Roll) | offen | offen |
| `NOWPAYMENTS_API_KEY` | `.env.payments` + NOWPayments-Dashboard | 12 Monate | offen | offen |
| `NOWPAYMENTS_IPN_SECRET` | `.env.payments` + NOWPayments-Dashboard | 12 Monate | offen | offen |
| NOWPayments-Passwort (`NOWPAYMENTS_EMAIL` ist nur Kennung) | `.env.payments` + NOWPayments-Dashboard | 12 Monate | offen | offen |
| `POSTGRES_PASSWORD` (User `apinex`) | `.env.db` + DB | 12 Monate | offen | offen |
| `apinex_app`-Passwort (in `DATABASE_URL`) | `.env.payments` + DB-Rolle | 12 Monate | offen | offen |
| `PAYMENTS_API_TOKEN` | `.env.payments` + Dashboard-Backend | 12 Monate | offen | offen |
| `GATEWAY_API_TOKEN` | `.env.payments` + Gateway | 12 Monate | offen | offen |
| `AWS_SECRET_ACCESS_KEY` (+ Key-ID) | `.env.offsite` + Hetzner-Console | 12 Monate | offen | offen |
| SMTP-Relay-Passwort | `/etc/msmtp/password` (root-only) | 12 Monate / nach Anbieter | offen | offen |
| age-Backup-Key (privat, **offline**) | Umschlag, Public in `.env.offsite` | nur bei Anlass | offen | — |

Sonderregel age-Key: Alte Dumps bleiben mit dem alten Key verschlüsselt —
den abgelösten Key behalten, bis der letzte damit verschlüsselte Dump aus
der Retention gefallen ist (90 Tage), sonst sind alte Generationen unlesbar.
„Offen" heißt: Stand auf dem VPS abgleichen und hier nachtragen — erst mit
eingetragenem Datum läuft die Fälligkeit.

## 7. Reicht Supabase Free dafür?

Ein Supabase-Projekt kann beliebig viele Tabellen nebeneinander halten, „mehrere
Sachen" sind also kein Problem. Free erlaubt **2 aktive Projekte** (500 MB DB,
5 GB Egress, keine automatischen Backups) und **pausiert nach 7 Tagen ohne
Datenbank-Aktivität** — ein pausiertes Projekt nimmt keine Zahlungen und keine
Webhooks mehr an, bis du es im Dashboard fortsetzt.

Für Geld würde ich das nicht wollen: **lass die Payments-DB auf dem Vultr-
Postgres** (kostenlos, kein Pause-Risiko, Backups per `pg_dump`). Zwei Dinge
sprechen zusätzlich dagegen, das Schema 1:1 nach Supabase zu ziehen:

1. `001_schema.sql` legt die Rolle `apinex_app` an — Supabase gibt dir keine
   `CREATE ROLE`-Rechte, das Skript bricht dort ab.
2. Supabase liefert dir nur den `postgres`-User; die getrennten Rechte
   (App darf Ledger nur anhängen) würden verwässern.

Wenn du Supabase trotzdem nutzen willst: dort nur die Tabellen anlegen (ohne
Rollen-Teil) und `DATABASE_URL` auf den Supabase-Pooler zeigen lassen — dann
brauchst du aber aktiv täglich Traffic oder Pro.
