# VPS-Abnahme — E2E-Checkliste (Zahlung bis Ledger)

Einmalig nach dem Go-live-Deploy, danach bei jedem Schema- oder
Geldfluss-Wechsel die betroffenen Blöcke. Alles `cd /opt/apinex` zuerst.
Abweichung = anhalten, Befund sichern, erst dann weiter.

Blöcke 3–4 kosten Echtgeld (10,00 € erstattbar, Coins irreversibel) und laufen
nur mit ausdrücklicher Freigabe — ohne sie entfallen sie ersatzlos; 0–2 und
5–6 sind ohne Echtgeld fahrbar.

## Freigabekriterien für Blöcke 3–4 (Echtgeld)

Voraussetzung für Blöcke 3–4 (alle 10 Punkte — kein implizites Go durch
grüne Blöcke 0–2/5–6):

- [ ] 1. Blöcke 0–2 grün belegt (Ergebnisse aus `VPS-ERGEBNIS.md` Häppchen 1 liegen vor).
- [ ] 2. Block 5 grün belegt (Ledger 0, Deferred dry-run 0, Reconcile 0 bzw. 2 ohne Keys, Watchdog 0, Heartbeats frisch, Platte unter 85 %).
- [ ] 3. Block 6 bekannt (nur Compose-Pfad, kein Tar-Fallback).
- [ ] 4. Alarmweg belegt: Cron-Mails kommen an, Dead-Man-Check grün.
- [ ] 5. Offsite-Kette geschlossen (`offsite ok` im Log).
- [ ] 6. Freigabe ausdrücklich erteilt und notiert (wer, wann, welche Blöcke, Höchstbetrag).
- [ ] 7. Beträge + Mittel fest: Stripe genau 10,00 € per echter Karte (3-D-Secure), NOWPayments max. 10 € Gegenwert aus echter Wallet (inkl. Netzwerkgebühr, irreversibel); kein Testmodus — ab 10-€-Minimum (freigegeben wegen Stripe-Fix), Coin live per `/min-amount` geprüft (z. B. LTC/TRX) und begrenzen den Totalverlust auf Taschengeld.
- [ ] 8. Zeitfenster tagsüber mit Puffer (bis zu 10 Min. bis `paid`; kein paralleler Deploy).
- [ ] 9. Abweichungs-Regel akzeptiert: bei `pending` anhalten + Befund sichern, nie von Hand buchen (append-only).
- [ ] 10. Refund-Beweis eingeplant: 10-€-Zahlung nach `paid` im Dashboard erstatten, Webhook + Gegenbuchung prüfen (`refunded_cents`, `refund`-Zeile, Saldo) — erst das schließt Block 3 ab.

## 0. Blocker vorher (sonst ist alles danach wertlos)

- [ ] `git pull` enthält den 001-Replay-Fix (sonst scheitert `migrate` auf frischem Volume). Prüfen: `grep -c "drop view if exists admin_orders" deploy/db/001_schema.sql` → mindestens 1.
- [ ] `deploy/.env.db`, `deploy/.env.payments` liegen (Keys echt, nicht Example).
- [ ] Cron installiert (sonst keine Heartbeats, keine Logs, keine Alarme):
```sh
sudo install -d -o 1000 -g 1000 -m 700 /var/lib/apinex /var/lib/apinex/heartbeat
sudo install -m 600 deploy/cron/apinex-payments deploy/cron/apinex-backup deploy/cron/apinex-migrate deploy/cron/apinex-offsite /etc/cron.d/
sudo install -m 644 deploy/logrotate/apinex /etc/logrotate.d/apinex
```
- [ ] `MAILTO` in `/etc/cron.d/apinex-*` ist eine echte Adresse (Platzhalter fängt nichts).

## 1. migrate: vom Deploy eingespielt, hier nur verifiziert

Schritt 3/7 des Deploys (`WITH_PAYMENTS=1 ./deploy.sh`) spielt ein: erst
Gate (`--dry-run`, Abbruch bei Drift), dann scharf. Dieser Block prüft nur
noch nach — nichts von Hand einspielen, solange der Deploy grün war.

```sh
C="docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml"
$C run --rm payments node scripts/migrate.mjs --dry-run --json; echo "exit=$?"
```

- [ ] Exit 0, `applied: [], skipped: 12`, `drifted: []` — eingespielt durch Schritt 3/7. Auf frischem Volume vor dem Deploy zeigte derselbe Befehl `applied` mit 12 Einträgen (= würde einspielen); es gibt kein `pending`-Feld.
- [ ] Nur wenn der Deploy ohne Payments-Overlay lief (Schritt 3/7: übersprungen): gleiches Kommando ohne `--dry-run --json` scharf einspielen, danach erneut dry-run → `applied: [], skipped: 12`.
- [ ] Abweichung Exit 1 (`drifted` nicht leer) → **Stopp**, Datei gegen `schema_migrations.checksum` prüfen. Exit 2 → DB/Env prüfen.

## 2. Caddy-Weiterleitung

- [ ] `curl -s https://apinex.bond/api/payments/health` → 200 (vorher: `sudo systemctl reload caddy` nach Regeländerung).
- [ ] Abweichung: kein 200 → `/api/payments/*`-Handle steht **vor** dem Website-Handle? Service auf `127.0.0.1:8090` erreichbar?

## 3. Stripe echt (Mindestbetrag 10,00 €, erstattbar)

```sh
TOKEN='<PAYMENTS_API_TOKEN>'
curl -sS -X POST https://apinex.bond/api/payments/checkout \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"provider":"stripe","email":"echt+stripe@example.com","amount":"10"}'
```

- [ ] 201 + `orderId` + `checkoutUrl` + `amountCents: 1000`. Im Browser echt zahlen.
- [ ] `curl -sS -H "authorization: Bearer $TOKEN" https://apinex.bond/api/payments/orders/<orderId>` → `status: paid` (spätestens nach 10 Min., sonst Block „Abweichung“).
- [ ] Ledger-Spur (Zahlen beispielhaft für volle 1000 ohne vorherigen Verbrauch):
```sh
ORDER=<orderId aus der Checkout-Antwort>
$C exec -T db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"select status, credited_cents, refunded_cents from orders where id = '$ORDER'\""
$C exec -T db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"select reason, delta_cents from credit_ledger where order_id = '$ORDER' order by id\""
```
(`\$` bleibt für den Container stehen, `$ORDER` expandiert der Host.)
- [ ] Order `paid`, `credited_cents = 1000`, genau eine Ledger-Zeile `topup +1000`, `users.balance_cents = 1000`.
- [ ] Abweichung Order dauerhaft `pending` → Stripe-Dashboard → Webhook-Deliveries (Signatur? Caddy-Pfad aus Block 2?). Abweichung Bilanz ≠ 1000 → Ledger-Zeilen zeigen, nichts von Hand buchen (append-only).

## 4. NOWPayments echt (irreversibel: echte Coins + Gebühr, kleinsten Betrag)

- [ ] Gleiches Schema wie Block 3 mit `"provider":"nowpayments"`: Invoice-URL → aus Wallet zahlen → IPN `finished` abwarten → Order `paid`, `provider_payment_id` gesetzt, Ledger `+Betrag`. Coin per `/min-amount` wählen (kleinstes Minimum, z. B. LTC/TRX — kein BTC/ETH mit schwankenden Gebühren).
- [ ] Listen-Auth (ohne Cent, jederzeit wiederholbar). Werte aus `deploy/.env.payments` exportieren, `TOKEN` aus Block 3 nicht wiederverwenden:
```sh
export NOWPAYMENTS_API_KEY=<key aus deploy/.env.payments>
export NOWPAYMENTS_EMAIL=<login aus deploy/.env.payments>
export NOWPAYMENTS_PASSWORD=<passwort aus deploy/.env.payments>
curl -s -o /dev/null -w '%{http_code}\n' 'https://api.nowpayments.io/v1/payment/?limit=1' -H "x-api-key: $NOWPAYMENTS_API_KEY"
# Key allein kann 401 liefern (Spec) — kein Stopp-Grund; entscheidend ist 200 MIT JWT:
NPT=$(curl -s -X POST 'https://api.nowpayments.io/v1/auth' -H 'Content-Type: application/json' \
  -d "{\"email\":\"$NOWPAYMENTS_EMAIL\",\"password\":\"$NOWPAYMENTS_PASSWORD\"}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).token))")
curl -s -o /dev/null -w '%{http_code}\n' 'https://api.nowpayments.io/v1/payment/?limit=1' \
  -H "x-api-key: $NOWPAYMENTS_API_KEY" -H "Authorization: Bearer $NPT"
# erwartet: 200 (JWT war das fehlende Stück; begrenzt gültig, bei 401 neu holen — der Service macht das selbst).
```
- [ ] Abweichung IPN kommt nie → NOWPayments-Dashboard IPN-Log (Callback-URL öffentlich erreichbar?).

## 5. Cron-Testläufe (nicht auf 4:20 warten)

```sh
$C run --rm -v /var/lib/apinex:/state payments node scripts/ledger-check.mjs --state /state/ledger-check.json >> /var/log/apinex-ledger.log 2>&1; CODE=$?; [ $CODE -eq 0 ] && date +%s > /var/lib/apinex/heartbeat/ledger; echo "exit=$CODE"
$C run --rm payments node scripts/deferred-refunds.mjs close --days 7 --dry-run >> /var/log/apinex-deferred.log 2>&1; CODE=$?; [ $CODE -eq 0 ] && date +%s > /var/lib/apinex/heartbeat/deferred; echo "exit=$CODE"
$C run --rm payments node scripts/provider-reconcile.mjs --since-days 2 >> /var/log/apinex-reconcile.log 2>&1; CODE=$?; [ $CODE -eq 0 ] && date +%s > /var/lib/apinex/heartbeat/reconcile; echo "exit=$CODE"
$C run --rm -v /var/lib/apinex:/host-state:ro -v /var/log:/var/log:ro payments node scripts/cron-watchdog.mjs >> /var/log/apinex-watchdog.log 2>&1; CODE=$?; [ $CODE -eq 0 ] && date +%s > /var/lib/apinex/heartbeat/watchdog; echo "exit=$CODE"
```
(Seiten-Effekte wie die Cron-Zeilen: Log wächst immer, Stempel nur bei Exit 0 — sonst wären die Prüfungen unten auf frischem System unerfüllbar.)

- [ ] Ledger 0 (frisch: Baseline angelegt), Deferred dry-run 0, Reconcile 0 (mit Keys; ohne Keys Exit 2 = Normalfall vor Go-live), Watchdog 0 still.
- [ ] `cat /var/lib/apinex/heartbeat/*` — alle Stempel frisch; `ls -la /var/log/apinex-*.log` — alle gewachsen.
- [ ] Abweichung Exit 1 irgendwo → Report lesen, dokumentierten Fluss nutzen (nie von Hand löschen/schließen).
- [ ] Plattenwächter belegt: `… run --rm -v /var/lib/apinex:/host-state:ro -v /var/log:/var/log:ro payments node scripts/cron-watchdog.mjs --json` zeigt `state`+`logs` mit `usePercent` (Warnschwelle 85 %, still darunter); bei voller Platte (`df -h` ≥ 85 %) meldet der Watchdog `disk … full` mit Exit 1 — *das* ist der Alarm, nicht erst der stumme Postgres-Stillstand.

## 6. Deploy-Pfad (nur Compose, ohne Prod anzufassen)

- [ ] `grep -c "artifacts" deploy.sh` → 0; `grep -n "docker compose up -d --build" deploy.sh` zeigt den einzigen Build/Deploy-Pfad.
- [ ] Bekannt: Primärpfad bleibt `docker compose up -d --build`; bei Build-Fehler alter Container bis zum erfolgreichen Start stehen lassen, sonst Neustart des alten Stands. Nachweis per Log-Zeilen; Ursache bei Fehlschlag in `TROUBLESHOOTING.md`, Abschnitt „Ports“.
- [ ] Live-Drill (Build absichtlich brechen) nur mit Freigabe — stoppt den Service kurz. Kein Pflichtteil dieser Abnahme.

## 7. Ergebnis (ausfüllen, nicht löschen)

| Block | Erwartet | Beobachtet | Abweichung |
|---|---|---|---|
| 1 migrate | Exit 0, clean nach scharf | | |
| 2 Caddy | 200 auf /health | | |
| 3 Stripe | paid + 1000 im Ledger | | |
| 4 NOWPayments | paid + Ledger + 200er-Liste mit JWT | | |
| 5 Cron | Exits ok, Heartbeats frisch | | |
| 6 Deploy-Pfad | Compose up --build, kein Tar-Fallback | | |

Abgenommen am: ________  Durch: ________  Nächste Abnahme (Quartal/Schemawechsel): ________
