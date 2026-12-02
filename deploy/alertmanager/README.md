# Alertmanager — Ops-Alerts per Mail

Kette: Prometheus (`deploy/prometheus.yml`, Block `alerting:`) wertet die Regeln
aus `deploy/alert-rules.yml` aus und schickt feuernde Alarme an den
Alertmanager; der routet sie und mailt sie über dasselbe SMTP-Relay wie die
Cron-Jobs (`/etc/msmtp/msmtprc`, `PAYMENTS.md` §6b).

Ohne die Einrichtung unten feuern die Regeln ins Leere: Prometheus zeigt sie
unter `/alerts`, es geht aber keine Mail raus.

## 1. Was hier liegt

| Datei | Committet? | Zweck |
| --- | --- | --- |
| `alertmanager.yml.example` | ja | Vorlage: Route, Empfänger, Inhibition, SMTP-Platzhalter |
| `alertmanager.yml` | **nein** (gitignored) | echte Config, Kopie der Vorlage |
| `smtp-password` | **nein** (gitignored) | SMTP-Passwort, `root:65534`, Modus 440 |
| `test-alert.sh` | ja | feuert einen Testalarm und prüft, dass er ankam |
| `README.md` | ja | diese Anleitung |

Das Monitoring-Overlay mountet dieses Verzeichnis read-only nach
`/etc/alertmanager`; `--config.file` zeigt auf `alertmanager.yml` darin.

## 2. Einmal einrichten (VPS, rund 5 Minuten)

Voraussetzung: msmtp ist eingerichtet und beide Sendetests aus `PAYMENTS.md` §6b
sind grün — Alertmanager nutzt dasselbe Relay, es kommt also kein zweiter
Mailweg dazu.

```sh
cd /opt/apinex

# 1. Config aus der Vorlage; zu ersetzen sind nur die drei smtp_*-Werte.
sudo install -m 644 deploy/alertmanager/alertmanager.yml.example \
  deploy/alertmanager/alertmanager.yml
sudoedit deploy/alertmanager/alertmanager.yml
```

Die Werte stehen in `/etc/msmtp/msmtprc`: `host`/`port` ergeben
`smtp_smarthost`, `from` ergibt `smtp_from`, `user` ergibt
`smtp_auth_username`. `to:` bleibt die Alarm-Mailbox — dieselbe Adresse wie
`MAILTO` in `deploy/cron/apinex-*`.

```sh
# 2. Passwort als eigene Datei, lesbar für nobody (uid/gid 65534) im Container.
#    msmtp schreibt /etc/msmtp/password ohne Zeilenumbruch (printf).
sudo install -m 440 -o root -g 65534 /etc/msmtp/password \
  deploy/alertmanager/smtp-password

# 3. Config prüfen, bevor der Container startet (sonst Crash-Loop).
docker compose -f docker-compose.yml -f deploy/docker-compose.monitoring.yml \
  run --rm --no-deps --entrypoint amtool alertmanager \
  check-config /etc/alertmanager/alertmanager.yml
```

Erwartet: `SUCCESS`. Ein Fehler nennt Datei und Feld — dann Schritt 1
korrigieren, nicht den Container starten.

```sh
# 4. Stack starten (mit Payments-Overlay, wenn der Service läuft — siehe §5).
docker compose -f docker-compose.yml -f deploy/docker-compose.db.yml \
  -f deploy/docker-compose.payments.yml \
  -f deploy/docker-compose.monitoring.yml up -d

# 5. Erreichbarkeit (Loopback; von außen bewusst nicht erreichbar).
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9093/-/ready   # 200
```

Nach einem `git pull`, der `alertmanager.yml.example` ändert, die echte Datei
angleichen — die Vorlage ist die Quelle, die Kopie läuft:

```sh
diff -u deploy/alertmanager/alertmanager.yml.example deploy/alertmanager/alertmanager.yml
```

Erwartet sind Unterschiede nur in den drei gesetzten `smtp_*`-Werten; jede weitere
Abweichung ist eine Änderung, die noch nicht in der Kopie angekommen ist.

## 3. Testalarm — Kette prüfen

```sh
sh deploy/alertmanager/test-alert.sh
```

Erwartet: `Testalarm TestAlarm aktiv (endsAt …)`. Das Skript prüft Annahme,
Speicherung und Prometheus-Erkennung und stößt den Versand an — die Mailbox
selbst kann es nicht lesen, der letzte Blick ist deiner. Danach:

- **Mail** in der Alarm-Mailbox, `group_wait` für `warning` ist 30 s. Betreff
  enthält `FIRING` und `TestAlarm`.
- **Entwarnung** nach `endsAt` (10 Minuten später), weil `send_resolved: true`
  gesetzt ist. Sie hängt an der nächsten Gruppenzustellung: `group_interval`
  beträgt 5 Minuten, die Mail kommt also bis zu 5 Minuten nach `endsAt`. Bleibt
  sie ganz aus, ist der Alarm noch offen — das ist die Aussage.
- **UI**: `http://127.0.0.1:9093` über einen SSH-Tunnel
  (`ssh -L 9093:127.0.0.1:9093 <user>@<vps>`), dort unter „Alerts“.

Ein zweiter Lauf mit demselben Namen wird nicht erneut gemailt (Alertmanager
entdoppelt nach Labels, solange der erste Alarm aktiv ist). Deshalb:

```sh
sh deploy/alertmanager/test-alert.sh TestAlarm2
```

Das Skript prüft zusätzlich, ob Prometheus den Alertmanager entdeckt hat
(`/api/v1/alertmanagers`). Ist Prometheus nicht erreichbar, sagt es das und
lässt den Test durch — die Mail kam ja aus dem Alertmanager. Von Hand:

```sh
curl -sS http://127.0.0.1:9090/api/v1/alertmanagers
```

Erwartet: `"activeAlertmanagers":[{"url":"http://alertmanager:9093/api/v2/alerts"}]`.
Fehlt der Eintrag, ist der `alerting:`-Block nicht geladen (Prometheus neu
starten, Config prüfen).

## 4. Betrieb

- **Wann gemailt wird, steht in der Vorlage:** `route:` in
  `alertmanager.yml.example` setzt `group_wait`/`repeat_interval` — `page` geht
  schneller raus und wird öfter wiederholt als `warning`, Entwarnungen kommen
  immer. `group_by: [alertname, severity]` hält einen Ausfall bei einer Mail pro
  Alarmname.
- **Inhibition:** die `inhibit_rules` derselben Datei unterdrücken Folgefehler,
  solange `SiteDown` bzw. `PaymentsDown` feuert; die Namen dort sind die
  Wahrheit.
- **Stummschalten** (mit Ablauf, damit nichts ewig stumm bleibt):

  ```sh
  docker compose -f docker-compose.yml -f deploy/docker-compose.monitoring.yml \
    exec alertmanager amtool silence add alertname=SiteDown \
    --duration=2h --comment="Wartung"
  ```

  `amtool` im Container spricht `http://localhost:9093` an — das ist richtig so.
- **Config ändern:** `alertmanager.yml` bearbeiten, `amtool check-config` (wie
  in §2), dann ohne Neustart übernehmen:

  ```sh
  curl -sS -X POST http://127.0.0.1:9093/-/reload
  ```

  Reload behält beides im Speicher. Auch ein normaler Neustart (`restart`,
  SIGTERM) verliert nichts: Alertmanager schreibt Silences und Notification-Log
  beim Beenden nach `--storage.path` (Volume `alertmanager-data`) und lädt sie
  beim Start wieder. Ein hartes Kill oder Stromausfall kann die letzten
  Änderungen verlieren; `down -v` löscht das Volume.
- **Mail-Links** zeigen auf `http://127.0.0.1:9093` (`--web.external-url`),
  funktionieren also nur mit Tunnel — beabsichtigt, die UI hängt an Loopback.

## 5. Der Payments-Job

Ohne Payments-Overlay hat `job="payments"` kein Ziel und `PaymentsDown` feuert
nach zwei Minuten — korrekt, der überwachte Service fehlt. Wer nur die Site
überwacht, silenced die Regel bewusst mit Ablaufdatum statt sie zu löschen; die
Kombination der Overlays steht in `DEPLOYMENT.md` §2.

## 6. Mail kommt nicht

| Symptom | Ursache | Prüfung / Fix |
| --- | --- | --- |
| `test-alert.sh`: HTTP 000 | Container down oder Config abgelehnt | `docker compose ps`, `docker logs alertmanager` |
| Log `error loading configuration file: … no such file` | `alertmanager.yml` fehlt (frischer Checkout) | §2 Schritt 1: Vorlage kopieren |
| Log `Notify for alerts failed` + `authentication failed` | Relay-Zugang falsch | die drei `smtp_*`-Werte gegen `/etc/msmtp/msmtprc` prüfen |
| Log `permission denied` beim Passwort | Datei für `nobody` nicht lesbar | `ls -l deploy/alertmanager/smtp-password` → `440 root 65534` |
| Log `connection refused` / Timeout | Egress 587 blockiert oder Relay down | `ufw status`, Relay-Host vom VPS aus testen |
| Alertmanager meldet Zustellung, Postfach leer | Relay hat abgelehnt oder Spamfilter | Relay-Log, Spam-Ordner, Absenderadresse beim Relay erlaubt? |
| Container startet nicht, `undefined receiver` o. ä. | Config-Fehler | `amtool check-config` (§2), `docker compose logs alertmanager` |

## 7. Grenzen

- Kein Grafana, kein PagerDuty, kein Telefonanruf: Mail ist der einzige Weg.
  Ein toter VPS mailt nichts — dafür ist der externe Dead-Man da
  (`BETRIEBSHANDBUCH.md` §9).
- Alertmanager und Prometheus hängen an `127.0.0.1`; öffentlich ist nur die
  Site. Zugriff auf die UIs ausschließlich per SSH-Tunnel.
- Die Regel-Namen sind mit den Inhibit-Regeln verzahnt; ein Rename ohne
  Nachziehen der `target_matchers` wird still wirkungslos. Der Test
  `payments/test/monitoring-contract.test.mjs` prüft genau das.
