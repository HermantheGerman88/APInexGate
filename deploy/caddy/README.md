# Caddy — die geladene Konfiguration prüfen und die Payments-Route setzen

> **Hinweis für diesen Repo-Stand:** Diese Seite beschreibt den Cloud-VPS mit
> Caddy als öffentlichem Proxy. Der hier ausgelieferte Site-Container nutzt
> nginx (`deploy/nginx.conf`) und leitet `/api/payments/*` bereits an den
> Payments-Service weiter — die Caddy-Route dient hier nur als Referenz.

Der Payments-Handle steht als Einfüge-Snippet in `Caddyfile.apinex.bond`;
der vollständige öffentliche Cutover steht in `Caddyfile.cutover.example`.
Ergänzt `PAYMENTS.md` §3. Alle Befehle laufen aus dem Repo-Root auf dem VPS, sofern
nicht anders angegeben. Diese Seite existiert wegen eines Symptoms, das schon
aufgetreten ist:

```sh
curl -s https://apinex.bond/api/payments/health
# {"message":"Route GET:/api/payments/health not found","error":"Not Found","statusCode":404}
```

## Warum das nicht Caddy ist

- Caddy antwortet auf eine **nicht gematchte** Route mit `200` und leerem Body —
  nie mit JSON.
- Die Website auf `127.0.0.1:8080` ist nginx mit statischen Dateien
  (`deploy/nginx.conf`); sie liefert HTML, kein JSON.
- Der Body oben ist der **Fastify-Standard-404** (`Route GET:/… not found`
  plus `error: "Not Found"`). Er stammt damit aus einer Node-App, nicht aus
  einem Proxy.

Ob diese App direkt hinter Caddy oder hinter einem Cloudflare-Worker läuft,
klärt Schritt 1. Steht Caddy davor, fehlt `/api/payments/*` in der
**geladenen** Konfiguration, oder eine `/api/*`-Regel beantwortet den Pfad
vorher. Die Datei im Repo kann dabei völlig richtig sein — entscheidend ist,
was Caddy wirklich geladen hat.

## 0. Diagnose-Skript

`deploy/hosting/health-check.sh` prüft beide Endpunkte und benennt den
Schuldigen, statt nur „rot" zu melden:

```sh
deploy/hosting/health-check.sh
LOCAL_URL=http://127.0.0.1:8090/api/payments/health \
PUBLIC_URL=https://apinex.bond/api/payments/health \
  deploy/hosting/health-check.sh
```

Relevant sind diese Urteile:

| Urteil | Bedeutung |
| --- | --- |
| `404 von einer anderen App (JSON statusCode)` | Proxy zeigt auf den falschen Upstream — dieser Runbook-Fall |
| `404 — Pfad nicht geroutet` | keine passende Regel (oder falscher Port/Pfad) |
| `502 ohne JSON` | Proxy erreicht den Service nicht |
| `ok` | 200, `status=ok`, `database=up`, alle Provider |

Exit 0 nur, wenn **beide** Aufrufe grün sind. Auf einem Dev-Rechner ohne
Payments-Container `LOCAL_URL` setzen, sonst urteilt das Skript über einen
fremden Prozess auf Port 8090.

## 1. Edge oder Origin?

Erst beweisen, wer antwortet — sonst arbeitet man an einer Caddy-Datei, die
Cloudflare nie fragt. Wichtig: **GET**, nie `-I`; der Service matcht nur
`GET`, ein HEAD landet in seiner 404.

```sh
curl -sS https://apinex.bond/api/payments/health -D- -o /tmp/public.json; head -c 300 /tmp/public.json; echo
curl -sS --resolve apinex.bond:443:127.0.0.1 \
  https://apinex.bond/api/payments/health -D- -o /tmp/origin.json; head -c 300 /tmp/origin.json; echo
```

- Bodies **gleich** → Caddy ist die Ursache, weiter mit Schritt 2.
- Bodies **verschieden** → ein Edge (Cloudflare Worker, Tunnel, Page Rule)
  beantwortet `/api/*`; dort fixen, nicht in Caddy.

Sonderfälle: Zertifikatsfehler gegen den Origin (Cloudflare Origin CA) → `-k`
ergänzen, nur der Body zählt. Kein Listener auf 443 (Tunnel) → den
`listen`-Wert aus Schritt 3 nehmen und das Schema daraus ableiten: TLS →
`curl -sk --resolve apinex.bond:<port>:127.0.0.1 https://apinex.bond/…`, reines
HTTP → `curl -H 'Host: apinex.bond' http://127.0.0.1:<port>/…`, Unix-Socket →
`curl --unix-socket <pfad> -H 'Host: apinex.bond' http://localhost/…`.

```sh
curl -sI https://apinex.bond/ | grep -iE '^(server|cf-ray|via)'
systemctl status cloudflared --no-pager
sudo ss -ltnp '( sport = :443 or sport = :80 )'
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}'
```

## 2. Welche Datei lädt der Dienst?

```sh
systemctl cat caddy | grep -E '^(ExecStart|ExecReload|User)='
ls -l /etc/caddy/
sudo grep -nE '^\s*(import|admin|order|route|handle|handle_path)' /etc/caddy/Caddyfile
```

Drei Dinge merken:

- `--resume` in `ExecStart`: dann lädt ein **Restart** die autosave-Config,
  nicht die Caddyfile — eine Dateiänderung bliebe wirkungslos.
- `admin off`: dann gibt es keine Admin-API (Schritt 3) und `reload` fällt aus.
- `User=`: meist `caddy`; davon hängen Leserechte und `validate` ab.

## 3. Die geladene Konfiguration auslesen

Die Admin-API zeigt das, was läuft — nicht das, was auf der Platte liegt:

```sh
curl -s http://127.0.0.1:2019/config/ -o /tmp/caddy-live.json; wc -c /tmp/caddy-live.json
python3 - <<'PY'
import json
cfg = json.load(open('/tmp/caddy-live.json'))

def walk(routes, depth=0):
    for r in routes or []:
        hs = r.get('handle') or []
        dials = [u.get('dial') for h in hs for u in (h.get('upstreams') or [])]
        print('  ' * depth, 'match=', r.get('match'), 'group=', r.get('group'),
              'handlers=', [h.get('handler') for h in hs], 'dials=', dials)
        for h in hs:
            walk(h.get('routes'), depth + 1)   # subroute-Ebene

for name, srv in cfg.get('apps', {}).get('http', {}).get('servers', {}).items():
    print('server', name, 'listen=', srv.get('listen'))
    walk(srv.get('routes'))
PY
```

Die Rekursion ist Pflicht: Caddy verpackt Site-Handles in
`{"handler":"subroute","routes":[…]}` — ein Dump nur der ersten Ebene zeigt
weder `/api/payments/*` noch `8090`.

Ohne python3:

```sh
curl -s http://127.0.0.1:2019/config/ | grep -o '"dial":"[^"]*"' | sort -u
curl -s http://127.0.0.1:2019/config/ | grep -o '"path":\[[^]]*\]' | sort -u
```

**Gesucht:** eine Route `path ["/api/payments/*"]` mit `dial "127.0.0.1:8090"`,
die vor der `/api/*`-Route der API-App greift.

Antwortet 2019 nicht (`admin off`), ist `caddy adapt --config /etc/caddy/Caddyfile --pretty`
**kein** Beweis für das Geladene — es zeigt nur, was die Datei ergäbe. Dann
zählen Verhalten (Schritt 4) und `journalctl -u caddy`. Wer die geladene
Config sehen will, ersetzt temporär `admin off` durch
`admin 127.0.0.1:2019` (ersetzen, nicht ergänzen — zwei `admin`-Direktiven
sind ein Startfehler) und **restartet** den Dienst; ein `reload` kann die
geänderte Datei nicht laden, solange die API aus ist. Nach dem Lesen den
Eintrag wieder entfernen und erneut restarten.

## 4. Wer beantwortet den Pfad?

```sh
curl -sS -D- http://127.0.0.1:8090/api/payments/health -o /tmp/p.json; head -c 200 /tmp/p.json; echo
curl -sS -D- http://127.0.0.1:8080/api/payments/health -o /tmp/s.json; head -c 200 /tmp/s.json; echo
curl -sS -D- https://api.apinex.bond/api/payments/health -o /tmp/a.json; head -c 200 /tmp/a.json; echo
```

| Befund | Ursache | Konsequenz |
| --- | --- | --- |
| `8090` → 200 `{"status":"ok","database":"up",…}`, `8080` → HTML-404 | Caddy routet `/api/*` an die API-App, Payments-Handle fehlt | Schritt 5 |
| `8080` → dasselbe Fastify-JSON | Catch-all zeigt auf die API-App (Port-Dreher) | Upstream prüfen, trotzdem Payments-Handle setzen |
| `8090` → nicht 200 | Payments-Container/Boot-Check | erst Service in Ordnung bringen (`docker logs`; fehlendes `deploy/db` → Exit 1) |
| `--resolve` 200, öffentlich 404 | Edge (Cloudflare) | dort fixen |

## 5. Block einsetzen (nicht überschreiben)

**Regel:** nie die ganze Datei überschreiben — live enthält oft weitere
vHosts (`api.apinex.bond`, Monitoring), die dabei verloren gingen. Also
`sudoedit` und den Block mergen. `install` ist nur sinnvoll, wenn `diff`
zeigt, dass die Live-Datei bereits identisch ist (dann gibt es nichts zu tun),
oder auf einem frischen Host ohne eigene Blöcke.

```sh
sudo cp -a /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date +%F-%H%M%S)
ls -l /etc/caddy/Caddyfile          # Owner/Modus erhalten (oft root:caddy 0640)
grep -n '/api/payments/' /etc/caddy/Caddyfile   # muss den Handle zeigen
sudoedit /etc/caddy/Caddyfile
```

Der Block steht als Snippet in `deploy/caddy/Caddyfile.apinex.bond`;
`PAYMENTS.md` §3 zeigt denselben Block zur Erklärung. Nur den `handle`-Block
kopieren, nicht die Datei als Ganzes. Er gehört in den
`apinex.bond, www.apinex.bond`-Block, **auf derselben Ebene** wie eine
vorhandene `/api/*`-Regel.

- **Nicht** in eine `handle_path /api/*`-Subroute hängen: `handle_path` strippt
  den Prefix, der Service sähe `/health` und antwortet wieder 404. Payments
  braucht den vollen Pfad → eigener `handle`, kein `handle_path`.
- **Position im Caddyfile ist egal**: `handle`-Blöcke werden nach Pfadlänge
  sortiert; `/api/payments/*` gewinnt vor `/api/*` und vor dem Catch-all. Nur
  innerhalb eines `route { … }` gilt die Schreibreihenfolge — dort muss der
  Payments-Block zuerst stehen.

Prüfen und laden:

```sh
sudo -u caddy -H "$(command -v caddy)" validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo journalctl -u caddy -n 40 --no-pager
```

`-H` ist nötig, sonst erbt `caddy` `HOME=/root` und die Validierung scheitert an
Storage-Rechten — das sieht wie eine kaputte Datei aus, ist aber keine.
`validate` provisioniert wirklich (TLS/Storage); ein Fehlschlag bei laufendem
Dienst ist kein Dateibeweis.

Schlägt `reload` fehl, **nicht** blind restarten: erst `journalctl` lesen und
die Datei korrigieren. Ein `restart` bei ungültiger Config nimmt die Website
mit in den Failed-Zustand. `restart` ist nur der Weg, wenn `admin off` gesetzt
ist oder `ExecStart` `--resume` nutzt — und auch dann erst nach `validate`.
Bei `--resume` lädt ein Restart die autosave-Config (Schritt 2), nicht die
Caddyfile.

Rollback:

```sh
sudo cp -a /etc/caddy/Caddyfile.bak-<ts> /etc/caddy/Caddyfile
sudo systemctl restart caddy     # lädt die Datei — außer ExecStart nutzt --resume
```

Bei `--resume` (Schritt 2) lädt auch dieser Restart die autosave-Config; der
Rollback wäre dann wirkungslos. In dem Fall mit
`sudo -u caddy -H "$(command -v caddy)" run --config /etc/caddy/Caddyfile`
gegenprüfen und den Unit-Eintrag ohne `--resume` fahren, bevor du es für
erledigt hältst.

## 6. Verifizieren — am Body, nicht am Statuscode

```sh
curl -s http://127.0.0.1:2019/config/ | grep -o '"/api/payments/\*"' | wc -l   # ≥ 1, nicht grep -c (zählt Zeilen)
curl -sS https://apinex.bond/api/payments/health -o /tmp/b.json -w '%{http_code}\n'; cat /tmp/b.json; echo
deploy/hosting/health-check.sh
```

Erfolg ist **bodygleich** mit `127.0.0.1:8090`:
`{"status":"ok","database":"up","providers":["stripe","nowpayments"]}`.

Signaturen zur Einordnung:

| Body | Herkunft |
| --- | --- |
| `{"message":…,"statusCode":404}` | fremde API-App |
| `{"error":{"code":"not_found"}}` | Payments selbst (falscher Pfad/Methode) |
| `{"error":{"code":"metrics_unavailable"}}` | Metrics-Route, Verzeichnis fehlt |
| `{"status":"ok","database":"up",…}` | Ziel erreicht |

## Wenn es danach noch 404 ist

- **Gleicher Fremd-Body, `8090` lokal 200** → die geänderte Datei wird nicht
  geladen: `--resume`, anderes `--config`, `import`, oder der Host-Matcher
  trifft nicht (`www` vs. Apex in einem separaten Block).
- **HTML-404** → der Catch-all→nginx greift, der Payments-Block ist nicht aktiv.
- **502/503** → Route greift, Upstream falsch (Port, Container down).
