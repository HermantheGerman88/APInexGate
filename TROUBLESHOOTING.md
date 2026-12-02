# Troubleshooting — APInex-Website (VPS, Docker, Site)

Stand: 25.11.2026. Symptom → wahrscheinliche Ursache → Behebung. Befehle laufen
auf dem VPS, sofern nicht anders vermerkt. Grundlagen: `VPS-CHECK.md`;
Deploy-Ablauf: `DEPLOYMENT.md`.

## 502 / "Application isn't responding" hinter dem Proxy

1. Läuft der Container? `docker compose ps` — Status muss `running (healthy)` sein.
2. Antwortet die Site direkt? `curl -s -o /dev/null -w "%{http_code}\n"
   http://127.0.0.1:8080/` — muss `200` liefern.
   - `200` direkt, aber 502 über Domain → Proxy-Ziel falsch (muss
     `127.0.0.1:8080` sein) oder Proxy-Dienst down (`systemctl status caddy`).
   - Kein `200` direkt → weiter unten bei „Container startet nicht“.

## Payments-Route antwortet mit fremdem JSON-404

`/api/payments/health` liefert `{"message":"Route GET:/api/payments/health
not found",…}` statt `200` → der Proxy zeigt auf die falsche App. Erst prüfen,
wer antwortet (Edge oder Origin), dann die **geladene** Konfiguration:
`deploy/caddy/README.md`. Das Diagnose-Skript ist
`deploy/hosting/health-check.sh`.

## Container startet nicht / wird nicht healthy

```sh
docker compose ps
docker compose logs site --tail 50
docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q site)"
```

- `nginx: [emerg] unknown "limit_..."` → eine `deploy/*.conf` fehlt im Image;
  `Dockerfile` kopiert 5 Confs (`security-headers`, `nginx.conf`,
  `ratelimit-zones`, `http-hardening`, `log-format-json`) — alle müssen in
  `deploy/` liegen.
- `unhealthy` dauerhaft → Healthcheck ruft `http://127.0.0.1:8080/` per `wget`
  auf; prüfen, ob nginx im Container auf 8080 lauscht
  (`docker compose exec site wget -q -O /dev/null http://127.0.0.1:8080/; echo $?`).
- Restart-Loop → `docker compose logs site` lesen, meist Config-Fehler; auf dem VPS
  zusätzlich per `nginx -t` gegenprüfen.

## Ports

- `Bind for 0.0.0.0:8080 failed: port is already allocated` → Fremdprozess auf
  8080: `ss -lntp | grep 8080`, dann Prozess stoppen oder Compose-Port ändern.
- 80/443 belegt trotz Proxy → zwei Proxys gleichzeitig (z. B. Host-nginx +
  Caddy). Einen wählen.

## SSH

- `Permission denied (publickey)` → Key nicht in `~/.ssh/authorized_keys` des
  Ziel-Users oder falsche Rechte (700/600, Owner der User).
- Timeout/Hang → Firewall/Security-Group blockt 22, oder falsche IP.
  Oracle Cloud: zusätzlich Ingress-Regel im Subnet beachten (UFW allein reicht
  dort nicht).

## 429 überall / Seite drosselt sich selbst

Die nginx-Zonen (`deploy/ratelimit-zones.conf`: `site` 20 r/s, `contact` 5/min)
greifen auch für legitimen Traffic, wenn alles über **eine** Proxy-IP kommt
(X-Forwarded-For nicht durchgereicht). Fix: im Host-Proxy `X-Real-IP` /
`X-Forwarded-For` setzen und in `deploy/nginx.conf` per `real_ip_header`
auswerten. Flood-Test: `ab -n 1000 -c 50 http://127.0.0.1:8080/` muss 429er nur
oberhalb der Zonen liefern.

## Falsche Preise / alte Modelle nach Deploy

Der Katalog wird zur **Build-Zeit** gezogen — ein `up -d` ohne `--build`
nutzt das alte Image. Fix: immer `docker compose up -d --build` (Kette und
Prüfung: `DEPLOY-GUIDE.md` §6).

## CSP-/Header-Probleme

- API-Calls der Doku-Seiten scheitern → meist falscher API-Host in der CSP;
  alle drei Stellen gemeinsam nachziehen (`DEPLOYMENT.md` §4, letzte Zeile).

## DNS / TLS

- Domain zeigt auf alte IP → `dig +short apinex.bond A` prüfen, TTL abwarten.
- Caddy holt kein Zertifikat → Port 80 von außen erreichbar? (`curl
  http://<vps-ip>/` direkt gegen IP testen), DNS bereits umgestellt?

## Platte voll / Image-Müll

```sh
df -h / && docker system df
docker system prune -af --volumes   # Vorsicht: löscht ungenutzte Volumes!
```

`--volumes` nur, wenn kein Overlay-DB-Volume mit Daten existiert
(`deploy/docker-compose.db.yml` nutzt persistente Volumes).

## Kontaktformular tut nichts

`PUBLIC_CONTACT_ENDPOINT` ist leer (Default) → Formular liefert bewusst nicht
aus. Endpoint setzen **und neu bauen** (`DEPLOYMENT.md` §4); Rest siehe
`DEPLOY-GUIDE.md` §5.
