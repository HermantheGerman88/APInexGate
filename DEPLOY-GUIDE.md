# Deploy-Guide — APInex-Website (VPS, Static-Hoster, Domain, DDoS)

Stand: 02.12.2026. Die Site ist ein statischer Astro-Build (`dist/`).
Zwei Wege führen live: **eigener VPS mit Docker/nginx** oder
**Static-Hoster** (Cloudflare Pages, Netlify, Vercel, GitHub Pages).
Welcher Host was ausliefert, steht in `DEPLOYMENT-MAP.md`.
Code-Review-Befunde stehen in `REVIEW.md`, Deploy-Bereitschaft in
`DEPLOY-READY.md` (6 Infos, die vor dem VPS-Deploy noch fehlen: Host/IP,
SSH-Zugang, Domain/DNS, Ports/Firewall/TLS, Build-Args, Secrets).

i18n-Status vorab: EN (ohne Prefix), DE (`/de`), ZH (`/zh`) sind verdrahtet —
`src/i18n/{en,de,zh}.ts`, Routen in `src/pages/`, `src/pages/de/`,
`src/pages/zh/`. Die Kernseiten (About, Changelog, Enterprise, Security,
Status) sind in allen drei Sprachen vorhanden, inklusive `hreflang`-Kette.
Doku- und Rechtsartikel bleiben bewusst EN (`/legal/*` ist `noindex`, bis die
Platzhaltertexte final sind). Themes: APInex-Default, GitHub dunkel, GitHub
hell — Umschaltung im Header, Persistenz über `localStorage`.

## 1. VPS-Optionen (Docker/nginx)

| Anbieter | Kosten | Eignung |
| --- | --- | --- |
| **Oracle Cloud Free Tier** | 0 € (dauerhaft): Ampere A1 bis 4 OCPUs/24 GB + 200 GB Boot-Volume, 10 TB Egress | Ideal: Compose-Stack + Monitoring + Proxy passt locker drauf |
| **Google Cloud Free** | e2-micro (US-Regionen) dauerhaft gratis + 300 $ Startguthaben/90 Tage | Gut zum Testen; danach e2-small ab ~25 $/Monat |
| **Vultr** | kein Free Tier; regulär ab ~3,50 $/Monat, oft 100–300 $ Promo-Guthaben | Günstig, schneller SSD-Start, Guthaben abgreifen |
| **Sonst gratis/nah dran** | Hetzner CX22 ~4,50 €/Monat (kein Free, aber billig und schnell); GitHub Student Pack (Guthaben u. a. bei DigitalOcean); Fly.io/Render-Free-Tiers (für diese statische Site eher Static-Hoster nehmen) | — |

Mindestprofil für diesen Stack: 1 vCPU, 1 GB RAM, 10 GB Disk (Basis-Site
allein); mit Monitoring/db-Overlay 2 GB RAM einplanen.

## 2. Deploy auf dem VPS (diese Site)

```sh
# 1. Repo klonen, auf dem VPS:
git clone <repo> apinex-website && cd apinex-website

# 2. Optional: Overlay-Secrets nur bei Bedarf anlegen
cp deploy/.env.db.example deploy/.env.db                 # dann POSTGRES_* setzen
cp deploy/.env.payments.example deploy/.env.payments     # Stripe/NOWPayments/Svix setzen

# 3. Bauen + starten (Build-Args bei Bedarf mitgeben)
docker compose up -d --build
# oder mit DB + Payments inkl. Migration/Healthchecks:
# WITH_PAYMENTS=1 ./deploy.sh

# 4. Prüfen
docker compose ps
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/models?group=free
docker compose exec site nginx -t   # Confs im laufenden Container prüfen (Host-nginx nutzt andere Pfade und prüft hier nichts)
```

**Vor dem Clone:** `git clone`/`git pull` setzen voraus, dass `Dockerfile`,
`docker-compose.yml`, `deploy.sh`, `deploy/` und diese Deploy-Doku im Remote
committed sind. Im aktuellen Working Tree sind diese Dateien noch untracked
(`git status`); bis zur Commit-Freigabe ist der Clone-Weg nicht reproduzierbar.

Reverse-Proxy davor (Caddy/Traefik/nginx auf dem Host) macht TLS + Hostnamen:
`apinex.bond` → `127.0.0.1:8080`. TLS gehört auf den Proxy, nicht in den
Container. `deploy/nginx.conf` enthält bereits Redirects alter Template-Routen,
Security-Header (HSTS/CSP/nosniff/Referrer/Permissions), Rate-Limit-Zonen
(`site` 20 r/s, `contact` 5/min), JSON-Access-Log und `/stub_status` nur für
private Netze. Flood-Test: `ab`/`wrk` gegen `/` und `/contact` fahren, 429er
und Prometheus-Target `up{job="nginx"}==1` gegen `REVIEW.md` abhaken.

Der VPS baut direkt aus dem Repo: `docker compose up -d --build`. Einen Tar-/`artifacts`-Transport gibt es nicht mehr; `deploy.sh` nutzt ausschließlich Compose. Docker/Compose bleibt Voraussetzung.

## 3. Externe Static-Hoster (ohne VPS)

### 3.1 Schritt für Schritt: Repo → Cloudflare Pages → apinex.bond (ohne VPS)

Die vollständige Klickfolge mit Projektname, Variablen und Smoke-Test steht in
`DEPLOY-PAGES.md`; die folgenden Schritte sind die Kurzfassung.

Ziel: Die Produktionsseite läuft auf `https://apinex.bond` direkt aus diesem
Repo — kein Server, kein Docker, kein SSH. Dauer ca. 20 Minuten, Kosten 0 €
(Pages Free reicht für diese Site).

**Voraussetzungen:** Cloudflare-Account (gratis), dieses Repo auf GitHub oder
GitLab, Zugriff auf die DNS-Zone von `apinex.bond` (ideal: Domain liegt schon
bei Cloudflare Registrar oder nutzt Cloudflare-Nameserver — sonst vorher
umstellen, siehe §4 unten).

**Schritt 1 — Projekt anlegen (empfohlen: Git-Anbindung):**

1. Cloudflare-Dashboard → Workers & Pages → Create → Pages → Connect to Git.
2. Repo `APInexGate` auswählen, Zugriff erlauben.
3. Build-Einstellungen setzen:
   - Framework preset: `None` (kein Framework-spezifischer Schritt nötig)
   - Build command: `npm run build:site`
   - Build output directory: `dist`
   - Root directory: `/` (Repo-Root)
4. Environment variables (Production) setzen — sie werden zur Build-Zeit ins
   HTML gebacken (öffentlich, keine Secrets!):
   - `PUBLIC_SITE_URL=https://apinex.bond`
   - `PUBLIC_APP_URL=https://apinex.bond`
   - `PUBLIC_API_BASE_URL=https://api.apinex.bond/v1`
   - Optional: `PUBLIC_STATUS_URL`, `PUBLIC_ANALYTICS_PROVIDER`,
     `PUBLIC_ANALYTICS_SCRIPT_URL`, `PUBLIC_ANALYTICS_SITE_ID` (siehe
     `.env.example`). `PUBLIC_CONTACT_ENDPOINT` leer lassen = Formular
     bewusst deaktiviert.
5. Node-Version: Pages nutzt Default-Node; dieses Repo braucht Node 22 — falls
   der Build mit alter Node-Version scheitert, Variable `NODE_VERSION=22`
   setzen.
6. Save and Deploy → erster Build läuft (~1–2 Min, darin enthalten:
   `sync-models.mjs` zieht den Katalog von
   `https://apinex.bond/api/public/models`, Fallback
   `src/data/catalog.external.json`). Ergebnis: Vorschau-URL
   `https://apinex-website.pages.dev`.

**Alternative ohne Git-Anbindung (Wrangler-CLI):**

```sh
npm ci --no-audit --no-fund
npm run build:site
npx wrangler pages deploy dist --project-name apinex-website
```

Der Projektname `apinex-website` steht bereits in `wrangler.toml`.

**Schritt 2 — Custom Domain `apinex.bond` verbinden:**

1. Im Pages-Projekt → Custom domains → Set up a custom domain →
   `apinex.bond` eingeben, aktivieren. Cloudflare legt automatisch den
   `CNAME`-Record an (falls die Zone bei Cloudflare liegt) und stellt das
   TLS-Zertifikat aus (Universal SSL, wenige Minuten).
2. `www.apinex.bond` genauso hinzufügen — oder als Redirect-Regel
   `www.apinex.bond/* → https://apinex.bond/:splat (301)` unter Rules →
   Redirect Rules, damit nur eine kanonische Domain lebt.
DNS-Einträge im Detail — diese Records braucht der Pages-Weg (Gesamtplan aller Hostnamen: §4):

   | Hostname | Typ | Ziel | Proxy | Fall |
   | --- | --- | --- | --- | --- |
   | `apinex.bond` | `CNAME` | `apinex-website.pages.dev` | proxied (orange Wolke) | Zone bei Cloudflare: wird beim Hinzufügen der Custom Domain automatisch angelegt |
   | `www.apinex.bond` | `CNAME` | `apinex-website.pages.dev` | proxied | dito; oder nur als 301-Redirect-Regel auf die Apex-Domain (Schritt 2.2) |
   | `apinex.bond` | `CNAME` | `apinex-website.pages.dev` | — (DNS-only beim Fremd-Hoster) | Zone **nicht** bei Cloudflare: manuell beim DNS-Hoster setzen, danach in Pages trotzdem als Custom Domain eintragen — TLS übernimmt weiterhin Cloudflare |

   Hinweise: Ein `CNAME` auf der Apex-Domain (`apinex.bond` ohne `www`) ist nur zulässig, weil Cloudflare CNAME-Flattening macht — bei Fremd-Hostern ohne Flattening stattdessen deren Apex-Weiterleitung (ALIAS/ANAME bzw. Weiterleitung auf `www`) nutzen. Mit Proxy (orange Wolke) kommen DDoS-Schutz und WAF gratis dazu (§5); ohne Proxy (DNS-only) antwortet Pages trotzdem, aber ohne Cloudflare-Schutzschicht. `api.`/`app.`/`staging.` bleiben unberührt (§4) — sie zeigen auf Gateway/Dashboard, nicht auf Pages.

**Schritt 3 — Verifizieren (Pflicht-Checks):**

```sh
curl -s -o /dev/null -w "%{http_code}\n" https://apinex.bond/
# 200 erwartet; dazu:
```

- [ ] `https://apinex.bond/models?group=free` lädt, Filter zeigt ausschließlich Free-Modelle (Referenz: 23 — Zahl folgt dem Katalog-Snapshot, siehe `REVIEW.md`-Protokoll).
- [ ] Legacy-Redirect greift: `https://apinex.bond/demo` → 301 auf `/models`
      (kommt aus `public/_redirects`, landet automatisch in `dist/`).
- [ ] Security-Header gesetzt: `curl -sI https://apinex.bond/ | grep -i
      "content-security-policy\|strict-transport"` (aus `public/_headers`).
- [ ] Canonical stimmt: Quelltext von `/` enthält
      `https://apinex.bond/...` (setzt `PUBLIC_SITE_URL` korrekt voraus).
- [ ] Browser-Smoke: Rechner, Docs-Suche, DE/ZH-Seiten, keine Console-Fehler
      (Referenzwerte: `REVIEW.md`-Protokoll).
- [ ] DNS-Propagierung: `dig +short apinex.bond` und `dig +short
      www.apinex.bond` zeigen auf Pages (bzw. über den Proxy), `curl -sI
      https://apinex.bond/ | grep -i location` liefert keinen Redirect-Loop;
      `http://apinex.bond/` springt per 301 auf HTTPS.

**Schritt 4 — Betrieb danach:** Jeder Push auf den verbundenen Branch baut und
deployt automatisch neu (Preview-Deployments für andere Branches inklusive).
Rollback: Pages-Projekt → Deployments → älteres Deployment → „Retry
deployment“ bzw. Rollback. Katalog-Updates kommen per Rebuild (manuell über
„Retry deployment“ anstoßbar). Danach gelten `BETRIEBSHANDBUCH.md` §2/§4/§7
(Uptime-Check von außen, keine Secrets in `PUBLIC_*`, `/legal/*` bleibt
`noindex`).

**Bekannte Grenzen dieses Wegs:** Kein Server → kein nginx (`deploy/nginx.conf`
mit Rate-Limit-Zonen und JSON-Logs greift hier nicht); L7-Schutz kommt von
Cloudflare (Free: 1 Rate-Limit-Regel für `/contact` nachrüsten). Wer später
Monitoring-Overlays, DB oder den AI-Tools-Proxy braucht, wechselt auf den
VPS-Weg (§2, `DEPLOYMENT.md`).

### 3.2 Übersicht aller Static-Hoster

Build-Befehl überall `npm run build:site`, Output-Verzeichnis `dist`. Die
Konfigurationen liegen im Repo — kein Nachbauen mehr nötig:

| Ziel | Dateien im Repo | Deploy |
| --- | --- | --- |
| **Cloudflare Pages** (Empfehlung) | `wrangler.toml`, `public/_headers`, `public/_redirects` | Repo verbinden (Build `npm run build:site`, Output `dist`) oder `npx wrangler pages deploy dist --project-name apinex-website` |
| **Netlify** | `netlify.toml` | Repo verbinden; Header/Redirects kommen aus `dist/_headers` + `dist/_redirects` |
| **Vercel** | `vercel.json` | Import, Framework „Other“, Output `dist`, `cleanUrls` aktiv |
| **GitHub Pages** | `.github/workflows/deploy-pages.yml` | Settings → Pages → Source „GitHub Actions“; Repo-Variablen `PAGES_CNAME` + `PUBLIC_SITE_URL` setzen |
| **VPS (Docker/nginx)** | `Dockerfile`, `docker-compose.yml`, `deploy/` | siehe §2 |

`_headers`/`_redirects` liegen bewusst in `public/`, damit Cloudflare Pages und
Netlify sie ohne Extra-Build-Schritt in `dist/` finden; nginx serviert sie nur
als harmlose statische Dateien und nutzt weiterhin `deploy/nginx.conf`.
GitHub Pages braucht `.nojekyll` — der Workflow legt es an und schreibt optional
den `CNAME`. Wichtig: GitHub Pages wertet weder `_redirects` noch `_headers`
aus, die Legacy-Redirects (`/demo`, `/developers`, …) und die CSP greifen dort
**nicht**; für Produktion ist Cloudflare Pages oder der VPS die richtige Wahl. Ohne Custom-Domain laufen Projekt-Seiten unter einem Pfad; dann
muss `PUBLIC_SITE_URL` auf diese URL zeigen, sonst stimmen Kanonicals und
Sitemap nicht.

CSP-Hinweis: `connect-src` nennt `https://api.apinex.bond`. Ändert sich der
API-Host, müssen `deploy/security-headers.conf`, `public/_headers` und
`vercel.json` gemeinsam nachgezogen werden.

## 4. Domain und Subdomains (apinex.bond)

DNS-Plan für die drei Hostnamen. Alle als DNS-Record anlegen, Cloudflare-Proxy
(orange Wolke) nur für die Website, Gateway/Dashboard direkt oder ebenfalls
proxied — je nach Rate-Limit-Strategie:

| Hostname | Dienst | Record / Ziel |
| --- | --- | --- |
| `apinex.bond` | Marketing-Website (dieses Repo) | `A`/`AAAA` → VPS-IP, nginx → `127.0.0.1:8080`; **oder** `CNAME` → Pages-Projekt |
| `www.apinex.bond` | Redirect | `CNAME` → `apinex.bond`, 301 im Proxy |
| `app.apinex.bond` | Dashboard (Keys, Usage, Balance) | eigener Container/Service; `PUBLIC_APP_URL` zeigt hierauf |
| `api.apinex.bond` | Gateway `/v1` (OpenAI-kompatibel) | Gateway-Port; steht in `PUBLIC_API_BASE_URL` und in der CSP (`connect-src`) |
| `staging.apinex.bond` | Preview/Abnahme | Deploy-Preview von Pages/Netlify oder zweiter Compose-Stack |

Registrar und Kosten:

- **Cloudflare Registrar**: Einkaufspreis, keine Marge, DNS + Proxy inklusive —
  für `apinex.bond` die einfachste Wahl (`.bond`-Renewpreis vorher prüfen).
- **Porkbun**: günstig, gratis WHOIS-Privacy; **Namecheap**: billiges erstes
  Jahr, Renew beachten.
- **Kostenlose Namen für Staging**: `*.pages.dev`, `*.netlify.app`,
  `*.vercel.app`, `*.github.io` sowie `duckdns.org`/`afraid.org`. Echte
  Gratis-TLDs (Freenom-Modell) sind tot — für Produktion ungeeignet.
- Ablauf: Domain registrieren → Nameserver zu Cloudflare → Records aus der
  Tabelle → TLS automatisch. Beim Wechsel des API-Hosts die CSP anpassen
  (§3, letzter Absatz).

## 5. DDoS-Schutz — was er ist und wer ihn liefert

Zwei Ebenen: **L3/L4** (Netz-/Transportflut, zustandslos wegfiltern) und
**L7** (HTTP-Floods, Bot-Muster, gezielte Endpunkt-Angriffe wie `/contact`).
Was hilft:

- **Cloudflare Free**: unmetered L3/L4/L7-Mitigation + 5-Sekunden-Check/
  Managed-Challenge, WAF-Basisregeln und Rate-Limiting (Free: 1 Regel) —
  für diese Site ausreichend, zusammen mit den nginx-Zonen im Repo
  (`site` 20 r/s, `contact` 5/min, `error_page 429 /429`).
- **Alternativen**: AWS Shield Standard (automatisch vor CloudFront/ELB),
  Google Cloud Armor (Pay-per-use), OVH/Hetzner (L3/L4 immer inklusive,
  L7 selbst bauen), Path.net covers (nur bei akutem Angriff nötig).
- Praxis für APInex: DNS + Proxy über Cloudflare (orange Wolke), Origin nur
  über Proxy erreichbar (Firewall: 80/443 nur Cloudflare-IP-Ranges,
  SSH nur eigene IP + Key), `/contact` zusätzlich serverseitig limitieren
  und CAPTCHA nachrüsten, sobald `PUBLIC_CONTACT_ENDPOINT` echt wird.
  Health-/Metrics-Endpunkte (`/stub_status` — in `deploy/nginx.conf` bereits nur für private Netze freigegeben — und Prometheus) nie öffentlich ohne Auth. `/status` dagegen ist eine öffentliche Marketing-Seite und bleibt erreichbar.

## 6. Katalogquelle und Fallback-Kette

Der Modellkatalog wird zur Build-Zeit gezogen und normalisiert:

1. **Primär (Source of Truth)**: `https://apinex.bond/api/public/models`
   (`MODELS_API` überschreibt). Liefert Preise, Kontext, Capabilities und
   Health-Status; `scripts/sync-models.mjs` schreibt
   `src/data/models.generated.json` (committet).
2. **Letzter Snapshot**: Ist der Endpoint nicht erreichbar, behält der Build
   den vorhandenen Snapshot — kein stiller Datenverlust.
3. **Versionierter Fallback**: Existiert noch kein Snapshot, greift
   `src/data/catalog.external.json` (OpenRouter Models API + LiteLLM-Kostenmap,
   beide ohne Key). Dort steht bewusst **kein** Health-Status, und der Fallback
   ist auf `MODELS_FALLBACK_LIMIT` (Default 60) Modelle begrenzt, damit aus
   einem API-Ausfall keine 400-Seiten-Explosion wird.

```sh
node scripts/sync-catalog-sources.mjs   # Fallback-JSON aus OpenRouter + LiteLLM neu ziehen
node scripts/sync-models.mjs            # Primärquelle ziehen (Teil von npm run build:site)
```

`sync:sources` ist absichtlich **nicht** Teil des Builds: der Build darf nicht
von zwei fremden APIs abhängen. Beide Skripte schreiben nichts, wenn die Quelle
nicht antwortet und bereits eine Datei existiert.

## 7. Was auf diesem Rechner nicht ging

- **Docker-Build/Deploy**: In der früheren Cloud-Sandbox gab es keinen
  nutzbaren Docker-Daemon (`/var/run/docker.sock` und
  `/run/containerd/containerd.sock`: permission denied, kein sudo; `runc`
  scheiterte zusätzlich an fehlender cgroup-Delegation); auf diesem
  Windows-Rechner ist die Docker-CLI nicht installiert. Ein echter
  `docker build`/`docker compose up -d --build` ist hier deshalb nicht
  möglich und wird nicht behauptet. Es gibt keinen Tar-/`artifacts`-Fallback
  mehr; der einzige Deploy-Weg ist `docker compose up -d --build` auf einem
  Docker-Host.
- **Design-Vorlage „Orbit“**: Der Pfad `L:\Musik\Arbeitsplatz\Webpage Orbit`
  liegt auf dem lokalen Windows-Rechner und ist aus der Sandbox nicht
  erreichbar. Für einen 1:1-Nachbau muss die Vorlage als ZIP oder
  Screenshot-Set im Chat landen.
