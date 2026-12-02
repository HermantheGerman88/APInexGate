# Discord-Ops-Alerts einrichten (Schritt für Schritt, erst lokal)

Interne Failures (`dispute-watch`-Befunde, `svix_send_failed`) pingen einen
Discord-Channel. Kunden-Webhooks bleiben unverändert bei Svix — Discord ist nur
der interne Lautsprecher (`payments/src/opsAlerts.mjs`, fail-open: leer = aus,
Fehler werfen nie).

![Discord-Ops-Fluss](/images/docs/discord-ops-flow.jpg)

## 1. Was du in Discord brauchst

- Einen Server, auf dem du **Manage Webhooks** darfst (Owner/Admin haben es).
- Zwei Text-Channels, z. B. `#ops-test` (jetzt lokal) und später `#ops` (VPS/Prod).
- Pro Channel max. 15 Webhooks, pro Server max. 1000 — ein Webhook postet genau
  in einen Channel.

## 2. Webhook anlegen (Desktop-App, 2 Minuten)

1. Server öffnen → oben links Pfeil neben Servername → **Server Settings**.
2. Links **Integrations** → Bereich **Webhooks** → **New Webhook** (heißt je nach
   Version auch *Create Webhook*).
3. Namen vergeben, z. B. `apinex-ops-test` (nicht `discord`/`clyde` im Namen —
   Discord lehnt das ab, max. 80 Zeichen). Avatar optional.
4. Ziel-Channel wählen: jetzt `#ops-test`.
5. **Copy Webhook URL** klicken → URL sieht so aus:
   `discord.com/api/webhooks/<id>/<token>`.
6. **Save** nicht vergessen.

Die URL ist das Passwort: Wer sie hat, kann in den Channel posten und den
Webhook löschen. Nie committen, nie in Screenshots zeigen, nie in den Chat
kleben — nur als Env setzen (Schritt 4). Zum Vergleich: Discord-Doku „Webhooks"
und Praxis-Guides beschreiben exakt diese Klickfolge
(Server Settings → Integrations → Webhooks → New Webhook → Copy URL).

## 3. Trocken-Test lokal (ohne Svix, ohne DB)

Aus `payments/` — Svix bleibt bewusst leer, damit garantiert nichts an Kunden
geht:

```sh
cd payments
DISCORD_OPS_WEBHOOK_URL='https://discord.com/api/webhooks/DEINE_TEST_URL' \
node --input-type=module -e "
import { createOpsAlerter } from './src/opsAlerts.mjs';
const alerter = createOpsAlerter({ config: { discord: { webhookUrl: process.env.DISCORD_OPS_WEBHOOK_URL } } });
console.log('enabled:', alerter.enabled);
console.log(await alerter.notify('Dry-Run Discord-Ops-Ping — bitte ignorieren (svix_send_failed-Test)', { event: 'dry_run' }));
"
```

Erwartet: `enabled: true` + `{ sent: true }`, Nachricht steht in `#ops-test`.

Verifiziert am 29.11.2026: genau 1 Ping über Webhook `freebuff ops` nach
`#ops-test` (`sent: true`), danach per API gelöscht — Kanal wieder leer.
Weitere Webhooks auf dem Server bleiben bewusst bestehen (extra konfiguriert).

Der Nachweis läuft bewusst über `sent: true` plus Test-Suite statt über einen
Kanal-Screenshot: die Testnachricht wurde gelöscht, ein Bild des leeren Kanals
würde nichts belegen.

**Offen (Stand 30.11.2026):** Der Trocken-Test wurde bisher **nicht ausgeführt**,
weil die (rotierte) Webhook-URL nie in `deploy/.env.payments` ankam — Zählung
`DISCORD_OPS_WEBHOOK_URL` = 0, die Datei enthält nur
`NOWPAYMENTS_PAY_CURRENCY` und `MIN_AMOUNT_CENTS`. Gespeichert wurde jeweils in
die Vorlage `deploy/.env.payments.example`, gelesen wird ausschließlich
`deploy/.env.payments` (`deploy/hosting/container-run.sh:17`). Kein Screenshot:
es wurde nichts gesendet, der Kanal ist leer. Vor dem nächsten Versuch die im
Chat gepostete URL als kompromittiert behandeln: Webhook löschen, neu anlegen,
neue URL in `deploy/.env.payments` setzen.

`disabled` = URL leer. `send_failed` + Log `discord_ops_failed` = URL/Netz
prüfen. Ein 429 wird genau einmal nach `retry_after` wiederholt (Wartezeit
max. 2 s). Im laufenden Service steht jeder endgültige Fehlschlag danach als
`apinex_payments_ops_alert_failed_total{reason}` auf
`/api/payments/metrics` (Log-Feld `reason` + `retried`); der Dry-Run oben hat
keinen Zähler und zeigt das Ergebnis nur in seiner Ausgabe. Danach
Shell-History-Eintrag mit URL löschen (`history -d`).

Echte Prüfung danach: `node --test` (200 Tests; die fünf `opsAlerts`-Tests
decken disabled ohne Fetch, Trunkierung auf 2000 Zeichen, genau einen
429-Retry nach `retry_after`, gekappte Wartezeit samt gezähltem
`rate_limited`-Fehler und „kein Retry bei 500/Timeout/Netzwerk" ab).

## 4. Lokal verdrahten

In `deploy/.env.payments` (gitignored, Vorlage `deploy/.env.payments.example:90`):

```sh
DISCORD_OPS_WEBHOOK_URL=https://discord.com/api/webhooks/<test-id>/<test-token>
```

`payments` neu starten (lokal: Compose-Service `payments`; ohne Docker hier nur
vormerken). Leer = Discord aus, Svix läuft weiter. Was wann pingt:

- `svix_send_failed`: sofort `Svix send failed: <typ> order <id> provider <p>`
  (fire-and-forget, blockt die Provider-Antwort nicht, ändert Buchung/Retry nie).
- `dispute-watch` mit Befunden: `Dispute-Wächter: X neu, Y offen (Z dringend)` —
  Details weiter per Cron-Mail, Exit-Codes 0/1/2 unverändert.

## 5. Später VPS/Prod (nur vormerken)

- Dort zweiten Webhook auf `#ops` anlegen (eigene URL, Test-URL nie
  wiederverwenden).
- Auf dem VPS in `deploy/.env.payments` die Prod-URL setzen, nur `payments`
  neu starten (`docker compose ... up -d payments`), Health prüfen:
  `/api/payments/health`. Erster echter Ping kommt beim nächsten
  `dispute-watch`-Befund oder `svix_send_failed` — zum Forcieren den
  Trocken-Test von Schritt 3 auf dem VPS mit der Prod-URL wiederholen und die
  Test-Nachricht danach löschen.
- Limit: ~30 Nachrichten/Min. pro Webhook (ein 429 wird automatisch genau
  einmal nach `retry_after` wiederholt, Wartezeit auf 2 s gekappt), Inhalt
  max. 2000 Zeichen (wird automatisch gekürzt). Kein Kunden-Datensatz: Order-IDs und
  Beträge sind ok, keine Secrets, keine E-Mail-Listen.

## Troubleshooting

| Symptom | Ursache | Fix |
| --- | --- | --- |
| `disabled` | URL leer/ohne Scheme | Volle `https://discord.com/...`-URL als Env setzen |
| `send_failed`, HTTP 404 | URL gelöscht/rotiert | Neue URL kopieren, Env + Restart |
| `send_failed`, HTTP 429 | Rate-Limit | Warten, weniger pingen (nur Befunde, kein Herzschlag) |
| Name abgelehnt | `discord`/`clyde` im Namen | Neutral benennen (`apinex-ops`) |
| 16. Webhook geht nicht | Max. 15 pro Channel | Alten löschen oder neuen Channel |

Fotos: Die beiden Diagramme oben sind generierte Schaubilder. Echte
Klick-Screenshots bitte bei dir im Client ergänzen (Server Settings →
Integrations → Webhooks), sobald der Test-Webhook steht — die Stellen sind in
Schritt 2 markiert.
