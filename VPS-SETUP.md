# VPS einrichten — von der leeren VM zum deploy-bereiten Host (APInex-Website)

Stand: 25.11.2026. Einmaliger Weg von einer frischen VM (z. B. Oracle Cloud
Free Tier, Hetzner, Vultr — siehe `DEPLOY-GUIDE.md` §1) bis zu dem Zustand, den
`VPS-CHECK.md` verlangt. Danach deployen mit `DEPLOYMENT.md`.

Alle Befehle laufen **auf dem VPS**, als User mit sudo (Ubuntu/Debian-Beispiele).

## 1. User und SSH härten

```sh
adduser deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && chmod 700 /home/deploy/.ssh
# eigenen Public Key eintragen:
echo "ssh-ed25519 AAAA... you@laptop" > /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys && chown -R deploy:deploy /home/deploy/.ssh
```

SSH nur per Key erlauben (`/etc/ssh/sshd_config`: `PasswordAuthentication no`,
`PermitRootLogin no`), dann `sudo systemctl reload ssh`. Test in zweiter
Session, bevor die erste geschlossen wird.

## 2. Firewall: nur 22, 80, 443 von außen

```sh
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow 22/tcp comment 'SSH'
sudo ufw allow 80/tcp comment 'HTTP'
sudo ufw allow 443/tcp comment 'HTTPS'
sudo ufw --force enable && sudo ufw status
```

Hinweis für Cloudflare-Betrieb: 80/443 später auf die Cloudflare-IP-Ranges
einengen (`DEPLOY-GUIDE.md` §5).

## 3. Docker installieren

```sh
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker deploy
# neue Login-Session starten, dann prüfen:
docker --version && docker compose version && docker ps
```

Erwartung: keine `permission denied`-Fehler.

## 4. Reverse-Proxy mit TLS (Caddy-Beispiel)

TLS terminiert auf dem Host, der Container bleibt reines HTTP auf 8080.

```sh
sudo apt install -y caddy
sudo tee /etc/caddy/Caddyfile > /dev/null <<'EOF'
apinex.bond, www.apinex.bond {
    reverse_proxy 127.0.0.1:8080
}
EOF
sudo systemctl reload caddy
```

Caddy holt das Zertifikat automatisch (Port 80 muss erreichbar sein, DNS muss
bereits auf den VPS zeigen — `DEPLOY-GUIDE.md` §4). Alternative: Host-nginx mit
certbot; die Site-Confs aus `deploy/` gehören in den **Container**, nicht auf
den Host (`docker-compose.yml` baut sie ins Image ein).

## 5. Repo klonen und Deploy vorbereiten

```sh
git clone <repo> apinex-website && cd apinex-website
# Nur bei Overlay-Nutzung:
cp deploy/.env.db.example deploy/.env.db   # dann POSTGRES_* setzen
```

Build-Args (`PUBLIC_*`) vor dem ersten Build festlegen — sie werden ins Image
gebacken (Defaults: `.env.example`). Vollständige Tabelle und Rebuild-Regel:
`DEPLOYMENT.md` §4.

## 6. Abnahme der Einrichtung

`VPS-CHECK.md` von oben bis unten durchgehen — alle 7 Punkte müssen grün sein.
Erst dann `DEPLOYMENT.md` ausführen.
