# Betriebshandbuch — APInex-Website (VPS-Betrieb)

Stand: 02.12.2026. Fasst den laufenden Betrieb aus `DEPLOYMENT.md`, `VPS-CHECK.md`,
`TROUBLESHOOTING.md`, `DEPLOY-GUIDE.md` und `REVIEW.md` zusammen.
Die Site ist statisch (Astro-Build in `dist/`, nginx-unprivileged auf 8080) und
braucht im Normalbetrieb keine DB.

## 1. Betriebsübersicht

| Komponente | Was | Wo konfiguriert |
| --- | --- | --- |
| Site-Container | `nginxinc/nginx-unprivileged:1.27-alpine` + `dist/` | `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf` |
| TLS/Proxy | Caddy (oder Host-nginx/Traefik), `apinex.bond` → `127.0.0.1:8080` | Host, siehe `VPS-SETUP.md` §4 |
| Katalog | Build-Zeit-Sync aus `https://apinex.bond/api/public/models` | `scripts/sync-models.mjs`, `DEPLOY-GUIDE.md` §6 |
| Monitoring (optional) | Prometheus + Alertmanager (Mail) | `deploy/docker-compose.monitoring.yml`, `deploy/prometheus.yml`, `deploy/alert-rules.yml`, `deploy/alertmanager/` |
| Secrets (nur DB-Overlay) | `deploy/.env.db` | nie ins Repo, nie in `PUBLIC_*` |

## 2. Täglicher / wöchentlicher Betrieb

- **Täglich (Blick, 2 Min):** `docker compose ps` (healthy?), Proxy-Status
  (`systemctl status caddy`), öffentliche Startseite lädt.
- **Wöchentlich:** Platte (`df -h /`, `docker system df`), Log-Größen,
  `generatedAt` in `src/data/models.generated.json` (ändert sich nur bei
  Katalogänderung — sonst kein Rebuild nötig).
- **Monatlich:** Basis-Image-Stand prüfen (`nginxinc/nginx-unprivileged`,
  `node:22-bookworm-slim`), UFW-Regeln sichten.

## 3. Deploy-Regel

Deploys nur nach `DEPLOYMENT.md` §1–§6 (immer mit `--build`, danach
Pflicht-Checks). Kein Hotfix per `docker exec` im Container — Änderungen
gehören ins Repo, dann Rebuild. Direkte Eingriffe am VPS sind zu
dokumentieren (Datum, Befehl, Grund).

## 4. Monitoring und Alerting

Mit Monitoring-Overlay: Prometheus scraped nginx und (mit Payments-Overlay)
den Payments-Service (Target-Check: `DEPLOYMENT.md` §2), Regeln in
`deploy/alert-rules.yml`, Alertmanager mailt sie über das Relay aus
`/etc/msmtp/msmtprc` an die Alarm-Mailbox. Einrichtung, Testalarm und
Fehlersuche: `deploy/alertmanager/README.md`; ohne
`deploy/alertmanager/alertmanager.yml` startet der Alertmanager nicht und die
Regeln feuern ins Leere.
Health-/Metrics-Endpunkte (`/stub_status`, Prometheus) nie öffentlich ohne Auth
(`DEPLOY-GUIDE.md` §5). `/status` ist eine öffentliche Seite und bleibt erreichbar. Ohne Overlay: Uptime-Check von außen (z. B. Uptime
Kuma, Better Stack Free) auf `https://apinex.bond/`.

## 5. Backup

- **Pflicht:** Repo (Git) + `deploy/.env.*` (offline, verschlüsselt) +
  Dokumentation, welche Build-Args live sind.
- **Nur mit DB-Overlay:** nächtlicher `pg_dump`-Cron aufs Backup-Volume
  (`deploy/cron/apinex-backup`, 30 Tage Retention, Watchdog-überwacht),
  Restore-Drill vierteljährlich nach `DATABASE.md` §7b.
- Die reine Site braucht kein Inhalts-Backup: `dist/` ist jederzeit aus dem
  Repo rebuildbar. Einen Tar-/`artifacts`-Fallback gibt es nicht mehr;
  wiederhergestellt wird per `git clone` + `docker compose up -d --build`.

## 6. Incident-Ablauf

1. Symptom einordnen (`TROUBLESHOOTING.md`): 502 → Proxy vs. Container
   unterscheiden (`curl` gegen `127.0.0.1:8080`).
2. Evidenz sichern: `docker compose ps`, `docker compose logs site --tail 100`,
   `ss -lnt`, Proxy-Status — **vor** dem Neustart.
3. Mitigieren: `docker compose up -d --build` (frisches Image) oder Rollback
   (`DEPLOYMENT.md` §5).
4. Nachbereitung: Ursache in `TROUBLESHOOTING.md` ergänzen, wenn sie fehlt.

## 7. Sicherheit

- SSH nur per Key, Root-Login aus, UFW aktiv (22/80/443) — `VPS-SETUP.md` §1–2.
- 80/443 nur für Cloudflare-Ranges öffnen, sobald der Proxy davorsteht;
  SSH nur von eigener IP.
- Keine Secrets in `PUBLIC_*`-Args, kein `.env` ins Image, keine Keys in Logs
  (`DEPLOYMENT.md` §4).
- `/contact` rate-limitiert; CAPTCHA-Regel in `DEPLOY-GUIDE.md` §5 beachten.
- Rechtstexte (`/legal/*`) bleiben `noindex`, bis die Platzhalter final sind.

## 8. VPS-Neuaufbau nach Totalverlust (nummeriert)

Einzige Stelle mit der kompletten Reihenfolge — Details stehen in den
verwiesenen Anleitungen, hier steht nur *was* und *wonach*. Kein Schritt
überspringen, kein Schritt vorziehen (insb. kein Restore in ein Volume,
das noch alte Daten hält).

**0. Offline-Voraussetzungen** (ohne die nicht anfangen — alles andere
liegt auf dem toten VPS): Handoff-Bundle `apinex-handoff.bundle`
+ abgenommener Head aus dem `VPS-ERGEBNIS.md`-Kopf (Umschlag-Teil U11),
verschlüsselte Kopien von `deploy/.env.db`, `deploy/.env.payments`,
`deploy/.env.offsite`, age-Private-Key (`apinex-offsite-backup.key`),
SMTP-Relay-Zugang, Provider-Dashboard-Zugänge (Stripe, NOWPayments),
SSH-Key für den neuen VPS. Kein Remote vorhanden (`git remote -v` leer) —
nie eine Platzhalter-URL eintragen; Schritt 4 ist der einzige Code-Weg.

1. Frischen VPS starten (Mindestprofil: `VPS-CHECK.md` §1), SSH-Key hinterlegen.
2. User + SSH-Härtung + Firewall (`VPS-SETUP.md` §1–2).
3. Docker installieren (`VPS-SETUP.md` §3), danach `docker ps` ohne Fehler.
4. Code per Bundle legen (nie `git clone <repo>`):
   `scp apinex-handoff.bundle VPS:/opt/`, dort
   `git clone /opt/apinex-handoff.bundle /opt/apinex`, dann
   `git bundle verify` + Head gegen den `VPS-ERGEBNIS.md`-Kopf prüfen
   (`git rev-parse HEAD`) und auf den abgenommenen Stand stellen.
5. Secrets aus dem Offline-Backup zurücklegen: `deploy/.env.db`,
   `deploy/.env.payments`, `deploy/.env.offsite` — je 600, root:root.
6. `docker compose up -d` (DB-Overlay) — leere Volumes entstehen neu.
7. **Prod-Restore (kein Drill):** Nur auf den leeren Volumes aus Schritt 6 —
   auf belebter `db` verboten (dort nur Drill im eigenen Container/Volume,
   `DATABASE.md` §7b/§7c, nie in `db`).
   a. Ciphertext + Checksumme aus dem Bucket (`DATABASE.md` §7c, Region
   `nbg1`, Dateiname = Tagesdatum). b. OFFLINE entschlüsseln (nie auf dem
   VPS) + `sha256sum -c`. c. In die frische `db` einspielen (`pg_restore
   --clean --if-exists`, `DATABASE.md` §7). d. `migrate --dry-run`:
   erwartet clean (Tracker kam mit dem Dump mit).
8. Voll-Deploy: `WITH_PAYMENTS=1 ./deploy.sh` (`DEPLOYMENT.md` — Schritt
   3/7 fährt einen gated Apply-Lauf: plant zuerst, bricht bei Drift ab
   ohne etwas anzuwenden, spielt sonst scharf ein).
9. Reverse-Proxy + TLS + DNS (`VPS-SETUP.md` §4, `VPS-CHECK.md` §4+6).
10. Cron installieren: 4 Dateien nach `/etc/cron.d`, Logrotate, Heartbeat-
    Verzeichnisse (`VPS-ABNAHME.md` §0) — `MAILTO` ist die echte Adresse.
11. msmtp einrichten + beide Sendetests (`PAYMENTS.md` §6b), dann
    `deploy/alertmanager/alertmanager.yml` + `smtp-password` anlegen, das
    Monitoring-Overlay starten (`DEPLOYMENT.md` §2; `deploy.sh` startet es
    nicht mit) und den Testalarm schicken (`deploy/alertmanager/README.md`
    §2–3) — erst danach hat irgendein Alarm einen Empfänger.
12. Offsite-Push von Hand einmal auslösen (`DATABASE.md` §7c Schritt 4) —
    die Kette ist erst geschlossen, wenn `offsite ok` im Log steht.
13. Verifizieren: `VPS-ABNAHME.md` Blöcke 1 (migrate clean), 2 (Health 200),
    5 (Cron-Testläufe, Heartbeats frisch, Watchdog grün) — Blöcke 3–4 nur
    mit Echtgeld-Freigabe. Danach erster echter Reconcile (nur lesend).
14. Dead-Man neu scharf schalten (`BETRIEBSHANDBUCH.md` §9 Schritte 1–6:
    Ping-URL nach `/etc/apinex/ping-url`, Watchdog-Zeile, Hand-Ping →
    grün).
15. Ergebnis in die Abnahme-Tabelle (`VPS-ERGEBNIS.md`) eintragen —
    erst dann gilt der Neuaufbau als fertig, nicht schon bei grünem Deploy.

## 9. Externer Dead-Man bei VPS-Totalschaden (Konzept, nicht installiert)

Der interne Watchdog meldet Stille — aber nur, solange die Maschine lebt.
Stirbt der VPS (oder der Cron-Daemon), schweigt auch der Wächter, und
msmtp auf dem toten VPS verschickt nichts mehr. Diese Lücke schließt ein
Puls nach außen: Der VPS meldet sich regelmäßig bei einem externen
Monitor, und *dessen Schweigen* ist der Alarm.

Modell ist Push, nicht Pull: Die Watchdog-Cron-Zeile schickt bei Exit 0
(dieselbe Bedingung wie der lokale Heartbeat) einen HTTPS-Ping an eine
Geheim-URL. Pull (extern fragt Health-Endpoint an) fängt nur den
Totalausfall, nicht den toten Cron-Daemon — darum zweite Wahl.

- **Was pingt:** nur der Watchdog-Erfolg, alle 30 Minuten, Liveness ohne
  Inhalt (kein Geld, keine Orders verlassen den VPS — nur „ich lebe").
- **Wohin:** Ping-URL mit geheimer UUID, als root-only-Datei auf dem VPS
  (wie die anderen Secrets).
- **Toleranz außen:** Alarm nach 90 Minuten Funkstille (2 verpasste Pulse +
  Jitter). Enger lohnt nicht — der Puls läuft ohnehin nur alle 30 Minuten.
- **Was bei Schweigen alarmiert:** der externe Monitor mailt MAILTO
  unabhängig von VPS-msmtp. Fällt der VPS, ist das die einzige Mail, die
  noch rausgeht.

Lesart der Alarme (die Matrix ist der eigentliche Wert des Konzepts):

- Gar keine Mail (weder intern noch extern) → Normal. Ausnahme: Kommt
  monatelang nichts, obwohl Cron-Fehler bekannt sind, liegt es an der
eigenen Mailbox (Filter, Vollpostfach) — gelegentlicher Blick ins
  Monitor-Dashboard gehört dazu.
- Nur externe Mail → Maschine/Cron tot oder Egress/Monitor-Problem.
  Unterscheidung: VPS per SSH erreichbar? Nein → Provider-Status prüfen;
  wirklich tot → Neuaufbau nach §8; nur Netz weg → abwarten, die Pulse
  kommen von selbst zurück. Ja (SSH geht, lokaler Heartbeat frisch,
  ggf. WARNUNG-Mails im Postfach) → Egress oder Monitor prüfen — kein
  Geldproblem, **nicht** neu aufbauen.
- Nur interne Mail(s) → ein Cron meldet Fehler, Maschine und Puls leben.
  Ursache aus der internen Mail beheben; gelingt das innert 90 Minuten,
  bleibt die externe Mail aus — sonst kommt sie als Eskalation hinterher.
- Beide Mails → Watchdog-Fehler seit über 90 Minuten (die interne Mail
  nennt die Ursache). Kein Neuaufbau — Ursache beheben, die Pulse setzen
  von selbst wieder ein.

Entscheidung für die Außenseite: **Healthchecks.io, Free-Tier**
(Hobbyist: 20 Checks, Mail-Alarm, keine Kreditkarte — 1 Check genügt).
Begründung: Ein zweiter Host brächte wiederkehrende Kosten plus eine
weitere Maschine, die selbst Patches, Monitoring und einen eigenen
Alarmweg bräuchte — unverhältnismäßig für einen einzelnen VPS. Die fremde Abhängigkeit ist begrenzt:
Der Ausfall des Monitors steht bereits in der Matrix oben, und ein
Vendor-Wechsel kostet 5 Minuten (neue UUID-URL in eine Datei auf dem
VPS). Healthchecks.io ist zusätzlich Open Source — ein späterer
Eigenbetrieb bliebe möglich, kein Lock-in. Der Pull als Ergänzung bleibt geparkt: Die einzige Mehrdeutigkeit, die er
auflösen würde
(„extern tot, VPS lebt → Egress oder Monitor?"), klärt ein Hand-`curl`
auf die Ping-URL billiger.

Konkreter Cron-Entwurf (ENTWURF — kein Deploy in diesem Auftrag): Kein
zweiter Cron — die bestehende Watchdog-Zeile (`deploy/cron/apinex-payments`,
`*/30`) bekommt den Ping angehängt. So läuft der Watchdog weiter einmal
pro halber Stunde (ein Lauf, ein Log, keine überlappenden Containerstarts).
MAILTO steht bereits in der Datei. Die Zeile aus
`deploy/cron/apinex-payments` übernehmen und im Erfolgs-Zweig nach dem
Heartbeat den Ping einfügen:

```
# Ping-URL liegt in /etc/apinex/ping-url (600, root:root, genau eine Zeile).
# Nur bei Watchdog-Exit 0 pingen — dieselbe Bedingung wie der lokale Heartbeat.
*/30 * * * * root cd /opt/apinex && OUT=$(docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml -f deploy/docker-compose.payments.yml run --rm -v /var/lib/apinex:/host-state:ro -v /var/log:/var/log:ro payments node scripts/cron-watchdog.mjs 2>&1); CODE=$?; echo "$OUT" >> /var/log/apinex-watchdog.log; if [ "$CODE" -ne 0 ]; then echo "ALARM: cron-watchdog exit $CODE"; echo "$OUT"; else date +\%s > /var/lib/apinex/heartbeat/watchdog; curl -fsS -m 10 --retry 2 "$(cat /etc/apinex/ping-url)" >/dev/null 2>&1 || echo "WARNUNG: externer Ping fehlgeschlagen (VPS lebt, Monitor unerreichbar)"; fi; exit $CODE
```

Installationsschritte (noch nicht ausgeführt — kein Deploy in diesem Auftrag):

1. Healthchecks.io-Account (Hobbyist, gratis), neuer Check
   `apinex-watchdog`: **Periode 30 Minuten (1800 s), Grace 60 Minuten
   (3600 s)** — Down (und damit Mail) nach 90 Minuten Funkstille.
2. Benachrichtigung: Mail an MAILTO (echte Adresse); optional stündliche
   Erinnerung, solange der Check down ist (Email Reports).
3. Ping-URL (UUID-Format) kopieren — per `tee` nach
   `/etc/apinex/ping-url` (Verzeichnis 700, Datei 600, `root:root`,
   genau eine Zeile), nie in den Chat.
4. UFW-Egress prüfen (`ufw status` — Default `allow out` genügt; nur bei
eingeschränktem Egress `allow out 443/tcp` gezielt öffnen).
5. Watchdog-Zeile in `deploy/cron/apinex-payments` um den Ping erweitern
   (Block oben) und die Datei nach `/etc/cron.d` kopieren — MAILTO steht
bereits drin, `\%` ist bereits escapet, `curl`-Fehler kippen den
   Exit-Code nicht.
6. Abnahme: Ping von Hand (`curl` auf die URL → Check zeigt grün), dann
   Funkstille simulieren — aber so, dass garantiert nur der Ping
   betroffen ist: Vorher `grep -r hc-ping.com /etc/cron.d /opt/apinex` —
   einziger Treffer darf die Watchdog-Zeile sein. Dann `/etc/hosts`
   sichern (`cp -p /etc/hosts /root/hosts.vor-deadman-test`) und
   `hc-ping.com` auf `0.0.0.0` legen (trifft keinen lokalen Listener,
   `curl` scheitert sofort). Eintrag liegen lassen, bis die Down-Mail da
   ist (ca. 90 Minuten nach dem letzten grünen Ping) — intern kommen nur
   WARNUNG-Zeilen (Beweis, dass der VPS lebt). Danach sofort
   zurückrollen: Eintrag entfernen, per `getent hosts hc-ping.com` die
   echte IP prüfen, Ping von Hand → Check wird grün. Erst danach gilt
   der Dead-Man als scharf. Wird der Eintrag vergessen, bleibt der Check
   down und die Mails wiederholen sich — laut, nicht still.

Fehlalarm-Runbook (Down-Mail ist da — kurz, in dieser Reihenfolge):

1. Uhrzeit notieren. Down-Mail heißt nur „90 Minuten kein Puls",
   nicht „VPS tot“.
2. SSH auf den VPS: Geht nicht → Provider-Konsole (siehe
   `BREAK-GLASS.md`), ggf. Reboot, danach weiter bei 3.
3. `ls -l --time-style=full-iso /host-state/heartbeat/` — welcher Job
   ist seit wann still? Watchdog-Log prüfen: nur WARNUNG-Zeilen heißt
   der VPS lebt, nur die Pulse kommen nicht raus.
4. Proben-Rest prüfen: `grep hc-ping.com /etc/hosts` — Eintrag aus der
   Abnahme drin? Entfernen, `getent hosts hc-ping.com` muss die echte
   IP zeigen.
5. Ping von Hand: `curl -fsS -m 10 --retry 2 "$(cat
   /etc/apinex/ping-url)"` → Check grün? Ja → Fehlalarm (transient),
   30 Minuten abwarten — der nächste reguläre Puls kommt von allein.
   Nein → Egress prüfen (`ufw status`, Gegenprobe mit `curl` auf eine
   andere HTTPS-Adresse); VPS-seitig alles gut → abwarten, die Pulse
   setzen von selbst wieder ein.
6. Zurückrollen: jede Hand-Änderung (hosts, Cron) rückgängig machen,
   Hand-Ping → grün, 30 Minuten beobachten.
7. Wird der Check nicht grün → `BREAK-GLASS.md`; jede Aktion mit
   Uhrzeit notieren.
