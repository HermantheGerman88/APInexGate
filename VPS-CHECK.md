# VPS prüfen — Readiness-Check vor dem Deploy (APInex-Website)

Stand: 02.12.2026. Diese Checkliste läuft **auf dem VPS** (SSH) und entscheidet,
ob `docker compose up -d --build` dort gelingen kann. Jeder Punkt hat ein
Erwartungsergebnis — weicht etwas ab, steht die Behebung in `TROUBLESHOOTING.md`
oder `VPS-SETUP.md`.

Ergänzend: `DEPLOY-READY.md` (was im Repo deploy-fertig liegt),
`DEPLOYMENT.md` (der Deploy-Ablauf selbst).

## 0. Verbindung

```sh
ssh <user>@<vps-ip>
```

Erwartung: Login per Key, ohne Passwort-Prompt. Falls Passwort verlangt wird oder
die Verbindung hängt → `TROUBLESHOOTING.md`, Abschnitt „SSH“.

## 1. System (Mindestprofil: 1 vCPU, 1 GB RAM, 10 GB frei; mit Monitoring 2 GB RAM)

```sh
uname -a && cat /etc/os-release | head -2
free -h | head -2        # erwartet: gesamt ≥ 0,9 Gi (Basis) / ≥ 1,9 Gi (mit Monitoring)
df -h / | tail -1        # erwartet: ≥ 10 GB verfügbar
uptime                   # erwartet: load < vCPU-Anzahl
```

## 2. Docker

```sh
docker --version && docker compose version
docker info 2>&1 | head -3   # erwartet: keine "permission denied"
docker ps                    # erwartet: läuft, ggf. leere Liste
```

Erwartung: Docker Engine ≥ 24 mit Compose-Plugin v2, Daemon erreichbar.
Fehlt Docker oder kommt `permission denied` → `VPS-SETUP.md` §3.

## 3. Ports und Firewall

```sh
ss -lnt | grep -E ":80 |:443 |:${PORT:-8080} " || echo "nothing listening"
sudo ufw status 2>/dev/null || sudo iptables -L -n | head -10
```

Erwartung: 80/443 hält der Reverse-Proxy (vor seinem Setup: frei), der
Site-Container hält `${PORT:-8080}` (Compose mappt `${PORT:-8080}:8080`,
Default 8080; mit `PORT=3000 ./deploy.sh` also 3000) oder ist frei. Belegt ein
anderer Dienst diesen Port → `TROUBLESHOOTING.md`, Abschnitt „Ports“.

## 4. DNS (vom eigenen Rechner, nicht vom VPS)

```sh
dig +short apinex.bond A && dig +short apinex.bond AAAA
curl -s -o /dev/null -w "%{http_code}\n" https://apinex.bond/
```

Erwartung: A/AAAA zeigt auf die VPS-IP (oder auf den Static-Hoster, falls kein
VPS-Deploy geplant ist). Details: `DEPLOY-GUIDE.md` §4.

## 5. Repo und Build-Args (im Repo-Root ausführen)

```sh
git --version
ls Dockerfile docker-compose.yml deploy/nginx.conf
```

Erwartung: Git vorhanden, Repo geklont, alle drei Dateien da. Build-Args klären
(`PUBLIC_SITE_URL`, `PUBLIC_API_BASE_URL`, `PUBLIC_APP_URL`,
`PUBLIC_CONTACT_ENDPOINT`, Analytics) — Defaults stehen in `.env.example`,
alle Werte landen im HTML (keine Secrets!).

## 6. TLS-Terminierung

Klären, **bevor** der Container startet: Welcher Proxy macht TLS auf dem Host
(Caddy, Traefik, Host-nginx)? TLS gehört auf den Proxy, nicht in den Container.
Einrichtung: `VPS-SETUP.md` §4.

## 7. Optional: Monitoring/DB-Overlays

Nur falls `deploy/docker-compose.monitoring.yml`,
`deploy/docker-compose.db.yml`, `deploy/docker-compose.ai-tools-proxy.yml`
oder `deploy/docker-compose.payments.yml` genutzt werden:

```sh
ls deploy/.env.db deploy/.env.payments 2>&1
```

Erwartung: `.env.db` existiert nur mit DB-Overlay (aus `.env.db.example`,
echte `POSTGRES_*`), `.env.payments` nur mit `WITH_PAYMENTS=1` (aus
`.env.payments.example`, Stripe/NOWPayments/Svix). Die reine Site braucht keine DB.

Für das Monitoring-Overlay zusätzlich: `deploy/alertmanager/alertmanager.yml`
und `deploy/alertmanager/smtp-password` (`deploy/alertmanager/README.md` §2).
Ohne die Config startet der Alertmanager nicht, ohne die Passwortdatei mailt er
nicht.

## Ergebnis

Alle 7 Punkte grün → weiter mit `DEPLOYMENT.md`. Ein Punkt rot → erst
`VPS-SETUP.md` bzw. `TROUBLESHOOTING.md`, dann diese Liste erneut von oben.
