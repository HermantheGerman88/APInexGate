# Public Cutover — apinex.bond auf den VPS

Stand: 03.12.2026. Der Site-Container läuft bereits als Staging auf dem VPS
(`127.0.0.1:8080`, healthy, Smoke 43/43). Öffentlich antwortet weiterhin
**Cloudflare** (104.21.49.53 / 172.67.159.10, `Server: cloudflare`), nicht der
VPS.

## Empfehlung

**Ja, cutover — aber als geplantes, umkehrbares Fenster.** Der Container ist
verifiziert; das Risiko liegt nicht im Image, sondern in DNS, TLS und der
Tatsache, dass Caddy auf dem VPS heute nur `:80` als Catch-all für die
Assistant-App (`127.0.0.1:3390`) fährt. Ohne Host-Routing würde ein Cutover die
Assistant-App verdrängen.

Nicht ad hoc umschalten. Der Cutover braucht 30–45 Minuten und einen
Rollback-Punkt. Wenn du nur „die Website von Cloudflare auf den VPS“ willst,
ist der sicherste Weg: **Cloudflare Origin CA + Proxy bleibt orange + neuer
Caddy-Host-Block**.

## Ist-Zustand (verifiziert)

| Punkt | Wert |
| --- | --- |
| Öffentlich | `https://apinex.bond` → 200, `Server: cloudflare` |
| DNS | proxied Cloudflare (104.21.49.53, 172.67.159.10), TTL automatisch |
| VPS :80 | Caddy aktiv, Catch-all → `127.0.0.1:3390` (Assistant-App) |
| VPS :443 | **kein Listener** |
| Site | `apinex-site-1` healthy auf `127.0.0.1:8080`, 13 Routen 200, Smoke 43/43 |
| Payments | nicht deployed; `/api/payments/*` würde bis dahin 502/404 liefern |
| Oracle-Firewall | 80/443 sind nicht öffentlich freigegeben |

## Zuerst klären: Pages-Custom-Domain oder Worker-Route?

`wrangler.toml` deklariert das Pages-Projekt `apinex-website`, und
`DEPLOY-PAGES.md` beschreibt `apinex.bond` als Pages-Custom-Domain. Wenn die
Domain dort hängt, reicht ein A-Record-Wechsel **nicht**: Cloudflare routet die
Domain weiter auf Pages, unabhängig vom DNS-Ziel.

Vor jedem DNS-Schritt prüfen und dokumentieren:

```sh
npx wrangler pages project list
npx wrangler pages deployment list --project-name apinex-website
# Cloudflare Dashboard: Workers & Pages -> apinex-website -> Custom domains
# Cloudflare Dashboard: Workers Routes / Routes -> apinex.bond/*
curl -sI https://apinex.bond/ | grep -iE '^(server|cf-ray|cf-cache-status)'
```

Drei Fälle:

- **Pages-Custom-Domain aktiv:** Domain zuerst in Pages entfernen (die alten
  DNS-Ziele notieren; Cloudflare ändert/entfernt den Record dabei). Erst danach
  den A/AAAA-Record auf den VPS setzen. Rollback: Pages-Custom-Domain wieder
  hinzufügen.
- **Worker-Route `apinex.bond/*`:** Route im Dashboard deaktivieren oder auf
  eine andere Domain verschieben; sonst gewinnt der Worker vor DNS.
- **Nur DNS proxied, kein Pages/Worker:** der einfache A-Record-Weg unten.

Ohne diesen Check kann der Cutover nach dem ersten DNS-Schritt scheinbar
"nichts tun" — dann ist nicht Caddy schuld, sondern die Pages-Domain.

## Voraussetzungen (du)

1. **Oracle Security List:** Ingress TCP 80 und 443 aus `0.0.0.0/0` (bzw.
   restriktiver) freigeben. Ohne das erreicht Cloudflare den Origin nicht.
2. **Cloudflare-Zugang:** DNS-Record für `apinex.bond` (und `www`) sehen und
   ändern können; Zertifikat ausstellen können.
3. Entscheidung: **Origin CA** (empfohlen) oder DNS-only + Let's Encrypt.
4. Backup: aktuelles Caddyfile und DNS-Record exportieren.

## Warum Origin CA

Cloudflare bleibt orange (Proxy, WAF, Cache). Caddy bekommt ein
Cloudflare-Origin-Zertifikat für `apinex.bond` + `*.apinex.bond`; Cloudflare
verbindet sich mit **Full (strict)** auf 443. Kein ACME-Port-80-Tanz, keine
Downtime beim Zertifikat, kein öffentliches ACME-CHAOS.

Alternative: DNS zuerst auf „DNS only“, Caddy holt Let's Encrypt per HTTP-01,
danach wieder Proxy. Das ist mehr Schritte und hat ein kurzes Fenster ohne
Cloudflare-Schutz.

## Caddy-Konfiguration (nicht die ganze Datei ersetzen)

Die Vorlage `deploy/caddy/Caddyfile.cutover.example` enthält beide Blöcke:
Host-Block für `apinex.bond`/`www` auf 443 plus den bestehenden `:80`-Catch-all
für die Assistant-App. Auf dem VPS **mergen**, nicht die ganze Datei
überschreiben: den neuen Host-Block ergänzen und den vorhandenen `:80`-Block
durch die Vorlage ersetzen (kein zweiter `:80`-Block):

```sh
sudo cp -a /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date +%F-%H%M%S)
sudoedit /etc/caddy/Caddyfile
# genau ein globaler Optionsblock darf existieren:
grep -nE '^[[:space:]]*\{' /etc/caddy/Caddyfile
sudo -u caddy -H "$(command -v caddy)" validate --config /etc/caddy/Caddyfile
sudo -u caddy -H "$(command -v caddy)" adapt --config /etc/caddy/Caddyfile > /tmp/caddy.adapted.json
sudo systemctl reload caddy
sudo journalctl -u caddy -n 40 --no-pager
```

Hat die Live-Datei bereits einen globalen Block `{ … }`, **nicht** den Block aus
der Vorlage einfügen, sondern dort nur `auto_https disable_redirects`
ergänzen. Zwei globale Blöcke lassen Caddy nicht starten. `adapt` muss vor dem
Reload Exit 0 liefern; die Ausgabe nach `/tmp` verhindert nur, dass sie die
Konsole flutet.

Der `:80`-Catch-all bleibt für die Assistant-App. Der Host-Block leitet
`apinex.bond` und `www` auf HTTPS; `www` kann optional auf die Apex-Domain
redirecten. `/api/payments/*` geht nur dann an `127.0.0.1:8090`, wenn der
Payments-Service wirklich läuft — sonst erst einmal den Handle weglassen.

## Ablauf

### 1. Preflight (ohne öffentliche Änderung)

```sh
# Site-Container
docker inspect -f '{{.State.Health.Status}}' apinex-site-1
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/
docker run --rm --network host -v /home/ubuntu/apinex:/app:ro -w /app \
  node:22-alpine node scripts/smoke.mjs http://127.0.0.1:8080
```

Caddyfile sichern. DNS-Record (Typ, Name, Inhalt, Proxy-Status, TTL) notieren.

### 2. Zertifikat + Caddy vorbereiten

Origin-CA-Zertifikat in Cloudflare ausstellen, auf dem VPS nach
`/etc/caddy/certs/apinex-origin.pem` und `.key` legen (`caddy` muss lesen
können). Host-Block mergen, `validate`, `reload`. 443 lauscht jetzt, aber DNS
zeigt noch auf Cloudflare — öffentlich ändert sich nichts.

Lokal testen (umgeht DNS, prüft Host-Routing und Zertifikat):

```sh
curl -sk --resolve apinex.bond:443:127.0.0.1 https://apinex.bond/ -o /dev/null -w '%{http_code}\n'
curl -sk --resolve apinex.bond:443:127.0.0.1 https://apinex.bond/models?group=free -o /dev/null -w '%{http_code}\n'
```

### 3. Oracle-Firewall öffnen

80/443 in der Security List freigeben. Prüfen:

```sh
# von außen, nicht vom VPS
curl -sI --max-time 10 http://130.61.241.203/ | head -3
```

Solange DNS noch Cloudflare ist, bleibt die Assistant-App öffentlich
unverändert.

### 4. DNS umstellen

**Mit Origin CA (empfohlen): Proxy bleibt orange.** Nur den A-Record (und
AAAA, falls vorhanden) auf `130.61.241.203` setzen, TTL 300, SSL/TLS auf
**Full (strict)**. Cloudflare verbindet sich dann über 443 mit Caddy und dem
Origin-Zertifikat; es gibt kein öffentliches HTTP- oder Zertifikatsfenster.

```sh
dig +short apinex.bond @1.1.1.1
curl -sI --max-time 10 https://apinex.bond/ | grep -iE '^(HTTP|server|cf-ray)'
curl -sI --max-time 10 http://apinex.bond/ | head -3
```

Erst wenn der Origin direkt antwortet und das Zertifikat passt, ist der
Record-Wechsel fertig. `www` genauso.

**Nur bei Let's Encrypt (Alternative):** In der Caddy-Vorlage die `tls`-Zeile
entfernen (oder `tls deine@mail` setzen), Proxy zuerst aus („DNS only“), damit
Caddy HTTP-01 lösen kann; nach erfolgreicher Ausstellung wieder orange und
Full (strict). Das ist der einzige Fall mit einem kurzen direkten Fenster.

> Der Origin-Test mit `curl --resolve` aus Schritt 2 bleibt der Beweis, dass
> Caddy und das Zertifikat stehen — unabhängig davon, was der Edge-Cache noch
> zeigt. Nach dem Wechsel HTML purgen.

### 5. Abnahme

```sh
curl -sI https://apinex.bond/ | grep -iE '^(HTTP|server|cf-ray)'
for p in / /models?group=free /pricing /compare /contact /status /de /zh \
         /docs/quickstart /docs/rate-limits /credit /robots.txt /sitemap-index.xml; do
  printf '%s ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "https://apinex.bond$p"
done
docker run --rm --network host -v /home/ubuntu/apinex:/app:ro -w /app \
  node:22-alpine node scripts/smoke.mjs https://apinex.bond
```

Erwartet: 13× 200, unbekannt 404, Smoke 43/43. `Server: cloudflare` und
`CF-Ray` bleiben sichtbar (Edge); ob der Origin wirklich der VPS ist, zeigt
der direkte Test aus Schritt 2 plus die Caddy-Access-Logs, nicht der
Edge-Header.

### 6. Rollback (jederzeit)

1. Cloudflare-DNS-Record auf den alten Wert zurücksetzen (Proxy-Status wie
   vorher).
2. Falls die Pages-Custom-Domain entfernt wurde: sie in **Workers & Pages →
   apinex-website → Custom domains** wieder hinzufügen; falls eine Worker-Route
   deaktiviert wurde: Route wieder aktivieren. Ohne diesen Schritt zeigt DNS
   zwar wieder auf Cloudflare, aber Pages/Worker liefert die Domain nicht aus.
3. Caddyfile-Backup zurückkopieren, `caddy validate`, `reload`.
4. Assistant-App prüfen: `curl -sI https://apinex.bond/` und den bestehenden
   Assistant-Pfad.

Der Site-Container bleibt die ganze Zeit auf `127.0.0.1:8080` und wird nicht
verändert.

## Bewusste Grenzen

- **Payments** bleiben offen: ohne `deploy/.env.payments`/`.env.db` liefert
  `/api/payments/*` keinen gesunden Dienst. Der Cutover der statischen Site ist
  davon unabhängig; den Payments-Handle erst nach dem Payments-Deploy aktivieren.
- **Port 8080** bleibt extern zu. Öffentlich ist nur Caddy 80/443.
- **Cloudflare-Cache:** Nach dem Wechsel „Purge Everything“ oder mindestens die
  HTML-Route purgen, sonst kann die alte Edge-Kopie noch 200 liefern.
- **Caddy nicht neu starten**, wenn `reload` reicht. Ein Restart mit
  ungültiger Config nimmt auch die Assistant-App mit.
