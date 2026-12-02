# VPS-Ergebnis — Schablone (ausfüllen und als Text zurückschicken)

**Regeln:** Echte Ausgabe als Text einfügen (Terminal-Copy, kein Screenshot,
keine Nacherzählung, nichts kürzen). Pro Check: Befehl → Ausgabe → bestanden.
Abweichung = anhalten, Befund sichern (Order-ID, Ledger-Zeilen, Log-Auszug),
erst dann weiter. Zwei Häppchen: **(1) Blöcke 0–2, (2) Blöcke 5–6.**
Blöcke 3–4 nur mit Freigabe (siehe Freigabekriterien) — ohne sie entfallen sie.

Kopf (einmal ausfüllen):

- Datum/Uhrzeit:
- VPS (Host):
- Head auf dem VPS (`git rev-parse HEAD`):
- Bundle-Datum (falls per Bundle übertragen):

## Häppchen 1: Blöcke 0–2

### Block 0 — Blocker vorher

- [ ] 001-Replay-Fix drin. Befehl: `grep -c "drop view if exists admin_orders" deploy/db/001_schema.sql` → Ausgabe:
```
<hier einfügen>
```
Bestanden (mindestens 1): ja / nein

- [ ] `deploy/.env.db`, `deploy/.env.payments` liegen, Keys echt (Inhalt NICHT hierher kopieren, nur Dateinamen + `ls -l`-Zeilen). Befehl: `ls -l deploy/.env.db deploy/.env.payments` → Ausgabe:
```
<hier einfügen>
```
Bestanden: ja / nein

- [ ] Cron installiert. Befehl: `ls -l /etc/cron.d/apinex-* /var/lib/apinex/heartbeat/` → Ausgabe:
```
<hier einfügen>
```
Bestanden (4 Cron-Dateien + heartbeat-Verzeichnis da): ja / nein

- [ ] MAILTO echt (Adresse NICHT hierher kopieren — nur „echt" oder „Platzhalter"). Befehl: `grep -h MAILTO /etc/cron.d/apinex-*` → Ausgabe (Adresse schwärzen):
```
<hier einfügen>
```
Bestanden (überall echte Adresse, nirgends Platzhalter): ja / nein

### Block 1 — migrate (nur verifizieren, nichts einspielen)

Befehl:
```sh
C="docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml"
$C run --rm payments node scripts/migrate.mjs --dry-run --json; echo "exit=$?"
```
Ausgabe:
```
<hier einfügen>
```
Bestanden (Exit 0, `applied: []`, `skipped: 12`, `drifted: []`): ja / nein

### Block 2 — Caddy-Weiterleitung

Befehl: `curl -s -o /dev/null -w '%{http_code}\n' https://apinex.bond/api/payments/health` → Ausgabe:
```
<hier einfügen>
```
Bestanden (200): ja / nein

## Häppchen 2: Blöcke 5–6 (und 3–4 nur mit Freigabe)

### Block 5 — Cron-Testläufe (Befehle aus `VPS-ABNAHME.md` Block 5, der Reihe nach)

- [ ] Ledger-Check: `... exit=$?` → Ausgabe:
```
<hier einfügen>
```
Bestanden (Exit 0): ja / nein

- [ ] Deferred dry-run: `... exit=$?` → Ausgabe:
```
<hier einfügen>
```
Bestanden (Exit 0): ja / nein

- [ ] Reconcile: `... exit=$?` → Ausgabe:
```
<hier einfügen>
```
Bestanden (Exit 0 mit Keys, Exit 2 ohne Keys = Normalfall vor Go-live): ja / nein — Falls Exit 1: Report unten vollständig einfügen.

- [ ] Watchdog: `... exit=$?` → Ausgabe:
```
<hier einfügen>
```
Bestanden (Exit 0): ja / nein

- [ ] Heartbeats + Logs. Befehle: `cat /var/lib/apinex/heartbeat/*` und `ls -la /var/log/apinex-*.log` → Ausgabe:
```
<hier einfügen>
```
Bestanden (alle Stempel frisch, alle Logs gewachsen): ja / nein

- [ ] Plattenwächter-Beleg. Befehl: `... node scripts/cron-watchdog.mjs --json` (Mounts wie in Block 5) → Ausgabe:
```
<hier einfügen>
```
Bestanden (`state`+`logs` mit `usePercent`, still unter 85 %): ja / nein

### Block 6 — Deploy-Pfad

Befehl: `grep -c "artifacts" deploy.sh` → Ausgabe:
```
<hier einfügen>
```
Bestanden (0 Treffer; `deploy.sh` nutzt ausschließlich `docker compose up -d --build`): ja / nein

### Blöcke 3–4 — nur mit Freigabe (sonst ersatzlos streichen)

Pro Block: exakter Befehl aus `VPS-ABNAHME.md` → vollständige Ausgabe → Order-ID + Ledger-Zeilen (`select`-Ausgaben vollständig). Abweichung `pending`: Stripe-Dashboard/IPN-Log-Befund als Text dazu.

- [ ] Block 3 Stripe (10,00 €): Bestanden (paid + 1000 im Ledger): ja / nein
- [ ] Block 4 NOWPayments (max. 10 € Gegenwert inkl. Gebühr, z. B. LTC/TRX, Minimum live geprüft): Bestanden (paid + Ledger + 200er-Liste mit JWT): ja / nein

## Ergebnis-Tabelle (hinterher ausfüllen)

| Block | Erwartet | Beobachtet | Abweichung |
|---|---|---|---|
| 0 Blocker | Fix drin, Envs + Cron + MAILTO echt | | |
| 1 migrate | Exit 0, clean | | |
| 2 Caddy | 200 auf /health | | |
| 3 Stripe | paid + 1000 im Ledger | | |
| 4 NOWPayments | paid + Ledger + 200 mit JWT, max. 10 € inkl. Gebühr (z. B. LTC/TRX, Minimum live geprüft) | | |
| 5 Cron | Exits ok, Heartbeats frisch | | |
| 6 Deploy-Pfad | Compose up --build, kein Tar-Fallback | | |

Abgenommen am: ________ Durch: ________ Nächste Abnahme: ________
