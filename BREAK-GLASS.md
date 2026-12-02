# BREAK-GLASS-KARTE — APInex-Payments-Stack

**Nur für den Notfall (Betreiber ausgefallen). Zuerst ganz lesen, dann handeln.
Grundsatz: lesen → Lagebild → kleinstmöglicher Eingriff → alles aufschreiben.**

> Ausgefüllt gehört diese Karte **auf Papier in einen versiegelten Umschlag
> an einem zweiten Ort** — nie ausgefüllt committen, mailen oder chatten.
> Platzhalter `[EINTRAGEN: …]` handschriftlich nach dem Ausdrucken füllen.

## 0. Holen (Reihenfolge!)

1. Diese Karte + den versiegelten **Totalverlust-Umschlag** (Inhalt U1–U11, Verbrauchsfolge dort §5).
2. SSH-Zugang zum VPS: `[EINTRAGEN: Host, User, Key-Ort]` · VPS-Provider-Login: `[EINTRAGEN: URL, User, 2FA wo?]`
3. Zugang zur Alarm-Mailbox (alle Cron- + Dead-Man-Mails laufen dort ein — sie ist das Gedächtnis des Stacks).

## 1. Lagebild (nur lesen, ca. 10 Min.)

1. Alarm-Mail lesen: **was** meldet, **seit wann** (Dead-Man = Funkstille seit ~90 Min., Cron-Mail = konkreter Fehler mit Uhrzeit).
2. `ssh` auf den VPS. Tot? → weiter bei 4.
3. In `/opt/apinex`: `docker compose ps` — welche Container laufen?
4. `/health` und `/api/payments/metrics` aufrufen — antwortet der Service, was sagen die Gauges (`unbilled_cents`, `pending_orders_old`)?
5. Heartbeats prüfen: `/host-state/heartbeat/*` — welcher Job ist seit wann still? (Details: `BETRIEBSHANDBUCH.md` §9.)
6. Geld-Fall (Doppelbuchung, fehlende Gutschrift, Fälschungsverdacht)? → **sofort** `PAYMENTS.md` §6e.

## 2. Handeln (erst nach Lagebild)

- **Container down:** nur per Compose neu starten (`up -d <dienst>` — Namen aus der `ps`-Ausgabe), nie Prozesse von Hand killen, nie in der DB hand-editieren.
- **Platte voll (Watchdog meldet `full`):** alte Backups/Logs räumen, **keine** DB-Dateien anfassen.
- **Geld-Fall:** Ledger ist append-only — **niemals** `UPDATE`/`DELETE` auf `credit_ledger` oder `users.balance_cents`. Korrekturen nur als neue Gegenbuchung (`manual_adjustment`, sprechende `note`). Im Zweifel: einfrieren (keine weiteren manuellen Buchungen) und warten, statt „reparieren".
- **Funkstille, VPS lebt:** Cron-Daemon + `/etc/cron.d/apinex-*` prüfen, dann Fehlalarm-Runbook in `BETRIEBSHANDBUCH.md` §9 abarbeiten (hosts-Datei nur mit Backup + Rollback anfassen).
- **Verboten ohne Rücksprache:** Echtgeld-Testbuchungen, Secret-Rotation, `migrate`-Apply bei Drift-Warnung, Löschen von Backups/Containern/Volumes.

## 3. Wenn der VPS tot ist

1. Totalverlust-Umschlag öffnen (Inhalt U1–U11, Reihenfolge dort §5 — danach §8 abarbeiten).
2. Neuaufbau strikt nach `BETRIEBSHANDBUCH.md` §8, Offsite-Restore nach `DATABASE.md` §7c.
3. Danach prüfen: Offsite-Probe (`offsite ok`, §7c), Dead-Man neu scharf schalten + Ping von Hand (§9).

## 4. Orte-Liste (alles `[EINTRAGEN]` — hier steht absichtlich kein einziges Secret)

| # | Was | Wo | Umschlag |
|---|---|---|---|
| K1 | SSH-Key + Passphrase-Hinweis | `[EINTRAGEN]` | U2 |
| K2 | VPS-Provider-Login / Konsole | `[EINTRAGEN]` | U5 |
| K3 | Domain/DNS-Login | `[EINTRAGEN]` | U6 |
| K4 | Zahlungs-Provider-Logins (Dashboard, Keys) | `[EINTRAGEN]` | U7 |
| K5 | healthchecks.io-Login (Dead-Man) | `[EINTRAGEN]` | U8 |
| K6 | S3-/Offsite-Login (`nbg1`) | `[EINTRAGEN]` | U9 |
| K7 | age-Privatschlüssel (Backup-Entschlüsselung) | `[EINTRAGEN]` | U1 |
| K8 | Kopie `deploy/.env.*` (Secretsatz) | `[EINTRAGEN]` | U3 |
| K9 | Alarm-Mailbox-Zugang | `[EINTRAGEN]` | U10 |
| K10 | Repo-Zugang oder aktueller Bundle-Ort | `[EINTRAGEN]` | U11 |
| K11 | msmtp-Passwort + Dead-Man-Ping-URL | `[EINTRAGEN]` | U4 |

## 5. Danach

- Jede Aktion mit Uhrzeit aufschreiben (Rückseite dieses Blatts reicht).
- Betreiber informieren, sobald erreichbar — inklusive Notizen.
- Karte + Umschlag danach neu versiegeln und die Orte-Liste auf Vollständigkeit prüfen.
