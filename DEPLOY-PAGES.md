# Cloudflare Pages — Deployment-Klickfolge

Statischer Astro-Build, 231 Seiten, Ausgabe in `dist/`. Diese Datei ist die
maßgebliche Schritt-für-Schritt-Liste zum Live-Schalten; `DEPLOY-GUIDE.md` §3.1
verlinkt hierher. Sie ergänzt `VPS-DEPLOY.md` (Docker/Caddy) und ersetzt es nicht.

Stand: 2026-12-02

---

## 0. Voraussetzungen

- [ ] Das Repo liegt bei GitHub. Dieser Checkout hat
      `origin https://github.com/HermantheGerman88/APInexGate.git`; prüfen mit
      `git remote -v`. Ohne Remote Schritt 10 (Direkt-Upload) nutzen.
- [ ] Die Zone `apinex.bond` liegt im selben Cloudflare-Account (DNS wird dort verwaltet).
- [ ] Entscheidung aus Schritt 6 getroffen: wo läuft APInexGate (Dashboard)?

Lokal vorab einmal gegenprüfen:

```sh
npm ci
npm run build:site    # muss 231 Seiten bauen
ls dist/_headers dist/_redirects dist/404.html
```

`_headers` und `_redirects` liegen in `public/` und landen dadurch in `dist/`.
Cloudflare Pages liest beide dort automatisch — keine separaten Regeln im Dashboard.

---

## 1. Projekt anlegen (Git-Integration)

1. <https://dash.cloudflare.com> öffnen → **Workers & Pages**
2. **Create application** → Reiter **Pages** → **Connect to Git**
3. GitHub autorisieren (falls nötig) → Repository auswählen → **Begin setup**

## 2. Build konfigurieren

| Feld | Wert |
| --- | --- |
| Project name | `apinex-website` (bestimmt die `*.pages.dev`-URL; wie in `wrangler.toml`) |
| Production branch | `main` |
| Framework preset | `None` (explizite Befehle; kein Auto-Build) |
| Build command | `npm run build:site` |
| Build output directory | `dist` |
| Root directory | *leer lassen* (Repo-Wurzel) |

Der Build ruft zuerst `scripts/sync-models.mjs` auf und lädt den öffentlichen Katalog.
Ist der Endpunkt nicht erreichbar, baut er mit dem committeten Snapshot weiter — der
Deploy scheitert dadurch nicht.

## 3. Umgebungsvariablen setzen

**Settings → Environment variables** — für **Production** *und* **Preview** anlegen
(Cloudflare speichert beide getrennt; „Add variable" je Umgebung).

| Variable | Wert | Zweck |
| --- | --- | --- |
| `NODE_VERSION` | `22` | Build-Image ohne diese Variable kann eine ältere Node-Version wählen |
| `PUBLIC_SITE_URL` | `https://apinex.bond` | Canonical, Sitemap, JSON-LD |
| `PUBLIC_APP_URL` | `https://app.apinex.bond` | Dashboard-Links (siehe Schritt 6) |
| `PUBLIC_API_BASE_URL` | `https://api.apinex.bond/v1` | Code-Beispiele |
| `PUBLIC_STATUS_URL` | *leer* | interner Default |
| `PUBLIC_CONTACT_ENDPOINT` | *leer* | Formular bleibt ohne Versand |
| `PUBLIC_ANALYTICS_PROVIDER` / `_SCRIPT_URL` / `_SITE_ID` | *leer* | kein Analytics-Script |
| `MODELS_API` | *optional* | nur setzen, wenn der Katalog nicht öffentlich erreichbar ist |

Alle Werte sind öffentlich und stehen später im HTML — **keine Secrets eintragen**.
Geänderte Variablen greifen erst nach einem neuen Deploy (Schritt 4 wiederholen).

## 4. Ersten Deploy auslösen und prüfen

1. **Save and Deploy**
2. Build-Log beobachten: `231 page(s) built` und `sitemap-index.xml created`
3. Die angezeigte URL `https://apinex-website.pages.dev` öffnen

Prüfliste (manuell, 2 Minuten):

- [ ] `/` lädt, Sprachumschalter DE/ZH funktioniert
- [ ] `/de/docs/` und `/zh/docs/` laden einen Artikel
- [ ] `/models/<slug>` lädt eine Modellseite
- [ ] `/legal/imprint` und `/legal/privacy` laden (noindex ist gewollt)
- [ ] `/gibt-es-nicht` zeigt die 404-Seite (nicht die Startseite)
- [ ] `/demo` leitet mit 301 auf `/models` (aus `_redirects`)
- [ ] `/sitemap-index.xml` und `/robots.txt` antworten

Automatisch:

```sh
node scripts/smoke.mjs https://apinex-website.pages.dev
```

Pages wertet `_redirects` aus, deshalb **ohne** `SMOKE_SKIP=redirects`. Das Skript
prüft Routen, DE/ZH-Doku, Legal, Legacy-Redirects und die eingebetteten Daten der
React-Inseln.

## 5. Eigene Domain verbinden

1. Pages-Projekt → **Custom domains** → **Set up a custom domain**
2. `apinex.bond` eintragen → **Activate domain**
   Die Zone liegt im selben Account, daher legt Cloudflare den nötigen Record selbst an.
3. `www.apinex.bond` genauso hinzufügen.
4. Optional: **Rules → Redirect Rules** für `www` → `https://apinex.bond` (301), damit
   nur eine Variante indexiert wird.

**Achtung beim Umstellen:** `apinex.bond` zeigt heute auf den bestehenden Origin
(Cloudflare davor). Beim Aktivieren der Custom Domain werden die bisherigen
A-/AAAA-/CNAME-Records ersetzt. Notiere vorher den alten Origin-Hostnamen für den
Rollback (Schritt 8). Nach der Umstellung: **Caching → Configuration → Purge Everything**.

## 6. APInexGate erreichbar halten (kritisch)

Der Crawl vom 26.11.2026 hat gezeigt: `/keys`, `/login`, `/register`, `/playground` und
`/subscriptions` werden **von APInexGate** beantwortet (live alle HTTP 200), nicht vom
statischen Build. Pages kann diese Routen nicht liefern — ohne eine der Varianten sind
**834 interne Links** tot (Crawl über 228 Seiten, alle Modellseiten, Preis-CTAs).
Der aktuelle Build hat 231 Seiten; der Crawl wurde für diese Fassung nicht wiederholt.

**Variante A — empfohlen: eigene App-Subdomain**

- APInexGate auf `app.apinex.bond` betreiben (Caddy/Tunnel/Worker-Route dorthin)
- `PUBLIC_APP_URL=https://app.apinex.bond` setzen → Deploy neu auslösen

**Variante B — Site auf `www`, App auf Apex**

- Pages-Custom-Domain `www.apinex.bond`, APInexGate bleibt auf `apinex.bond`
- `PUBLIC_SITE_URL=https://www.apinex.bond` setzen (sonst zeigen Canonical und Sitemap
  auf die App-Domain)
- `apinex.bond` → 301 auf `www` per Redirect Rule

**Variante C — Worker-Route**

- Auf `apinex.bond/keys*`, `/login*`, `/register*`, `/playground*`, `/subscriptions*`
  eine Worker-Route zum bestehenden Origin legen. Mehr Aufwand, gleiche Wirkung.

Nach der Entscheidung: betroffene Links auf der Live-Domain einmal durchklicken
(Startseite → „API-Key holen", Modellseite → „Playground", Preise → „Abo-Pläne").

## 7. Live schalten — Cutover-Checkliste

- [ ] Preview-Deploy auf `*.pages.dev` ist grün (Schritt 4)
- [ ] Custom Domain zeigt „Active", Zertifikat ausgestellt
- [ ] `PUBLIC_APP_URL`/`PUBLIC_SITE_URL` passen zur gewählten Variante aus Schritt 6
- [ ] Smoke-Test gegen die echte Domain: `node scripts/smoke.mjs https://apinex.bond`
- [ ] Cache geleert, alter Origin bleibt für 24 h erreichbar
- [ ] `curl -sI https://apinex.bond/ | grep -i 'strict-transport\|content-security'`
      zeigt die Header aus `_headers`

## 8. Rollback

- **Nur Code:** Pages → **Deployments** → letzten grünen Deploy wählen → **Rollback**
- **Domain:** Custom Domain entfernen und die alten DNS-Records auf den vorherigen
  Origin zurücksetzen (deshalb Schritt 5: Hostname notieren). TTL ist bei proxied
  Records automatisch kurz, die Umstellung greift in der Regel binnen Minuten.

## 9. Automatische Deploys

- Push auf `main` → Production-Deploy
- Andere Branches und Pull Requests → Preview-Deploy auf eigener URL
- Preview-Deployments sind **öffentlich**, solange sie nicht über Cloudflare Access
  geschützt werden — keine unfertigen Inhalte mit echten Daten pushen.
- Optional **Settings → Build → Build watch paths**: nur `src/*`, `public/*`,
  `scripts/*`, `astro.config.mjs`, `package.json`, `package-lock.json` — dann lösen
  Änderungen an `payments/` oder `deploy/` keinen Site-Build aus.

## 10. Ohne Git: Direkt-Upload

Wenn du ohne Git-Integration deployen willst:

```sh
npm ci
npm run build:site
npx wrangler pages deploy dist --project-name apinex-website
```

Beim ersten Aufruf fragt Wrangler nach Login/Account. Danach: **kein** Auto-Deploy —
jede Änderung muss erneut hochgeladen werden. Für den Dauerbetrieb ist die
Git-Integration (Schritt 1) die bessere Wahl, weil jeder Commit nachvollziehbar bleibt.

## 11. Stolperfallen

- **Node-Version:** ohne `NODE_VERSION=22` kann der Build an neuerer Syntax scheitern.
- **Env-Änderung ohne Wirkung:** Variablen greifen nur bei einem neuen Deploy.
- **Trailing Slash:** Astro baut `dist/docs/index.html`; `_redirects` schickt `/docs`
  auf `/docs/`. Deep-Links immer mit abschließendem Slash verlinken.
- **`_redirects`-Syntax:** Cloudflare akzeptiert nur `from to status`, keine
  Host-Bedingungen. Domain-Redirects (`www` → Apex) gehören in Redirect Rules.
- **CSP:** `public/_headers` spiegelt `deploy/security-headers.conf`. Änderungen an
  einer Datei immer in der anderen nachziehen, sonst unterscheiden sich Pages und
  Docker-Deploy.
- **Limits (Free):** 500 Builds/Monat, 20.000 Dateien, 25 MiB pro Datei — dieser Build
  liegt mit 231 HTML-Seiten plus Assets weit darunter.
- **Keine Functions nötig:** `/api/*` gehört zum Gateway, nicht zu diesem Projekt.
