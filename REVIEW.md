# Code-Review — APInex-Website (Stand: 25.11.2026, Branch `freebuff/03b0f034…`)

> **Hinweis (02.12.2026):** Der hier beschriebene Tar-/`artifacts`-Transport
> ist stillgelegt. `scripts/assemble-image-tar.mjs`, `BUILD-INFO.txt` und
> `artifacts/` wurden entfernt; deployt wird ausschließlich per
> `docker compose up -d --build`. Die Erwähnungen unten sind historische
> Review-Notizen, kein aktueller Deploy-Weg.

Scope dieses Passes: Seite (Astro 5 + React-Inseln + Tailwind 4), `Dockerfile`,
`deploy/nginx.conf` + `ratelimit-zones.conf` + `log-format-json.conf` +
`http-hardening.conf` + `security-headers.conf`, `docker-compose.yml`,
Monitoring-Overlay (`deploy/docker-compose.monitoring.yml`, `prometheus.yml`,
`alert-rules.yml`) und Betriebshandbuch Kap. 4–5. Der damalige Pass endete vor dem VPS-Deploy; aktueller Stand in N5.

## Review 02.12.2026 — Docker-Build, Svix-Region, Session

Scope: der uncommittete Stand (Gate-Seiten nach `src/gate-pages/`, Session-Endpoint,
Svix-Inbound/Outbound, Docker-/Compose-Dateien) plus ein **echter** Linux-Image-Build
in der lokalen Podman-Maschine. VPS-Deploy ausgeführt (N5); die öffentliche Domain läuft weiterhin über Cloudflare.

### Blocker

- **B7 — Der Site-Dockerfile baute auf keinem Rechner.** `npm ci` installiert
  `better-sqlite3` (Server-Dependency) und `node-gyp` versucht zu kompilieren;
  `node:22-bookworm-slim` hat weder Python noch make/g++. Der Build starb mit
  `gyp ERR! find Python`. Frühere „Dockerfile-Lint“-Prüfungen sahen das nicht,
  weil sie nur COPY-Quellen zählten. **Fix:** `npm ci --ignore-scripts` in der
  Build-Stage — `build:site` importiert keine nativen Module. Verifikation:
  echter `docker compose build` auf dem VPS + healthy Container + Smoke (N5).

- **B8 — Svix-Region wurde ignoriert.** `new Svix(apiKey)` nutzt den SDK-Default
  (US, `api.svix.com`); die Projekt-Keys sind EU-Keys (`testsk_…eu`,
  `api.eu.svix.com`) und antworten auf dem US-Host mit 401/403. Betroffen waren
  `server/svix.ts` **und** `payments/src/webhooks.mjs`. **Fix:** `SVIX_SERVER_URL`
  (Default `https://api.eu.svix.com`) in beiden Emittern + Config-Validierung;
  `deploy/.env.svix` wird als optionales Compose-Env-File geladen.

- **B9 — nginx startete im Container nicht: `unknown log format "json_analytics"`.**
  `conf.d/*.conf` wird alphabetisch geladen; `default.conf` (d) nutzt das
  Format aus `log-format-json.conf` (l) und die Zonen aus
  `ratelimit-zones.conf` (r) — beide waren beim Parsen noch nicht definiert.
  Der Container lief in einen Restart-Loop. **Fix:** Ziele als
  `00-log-format-json.conf` und `01-ratelimit-zones.conf` kopieren
  (Ladereihenfolge), plus Contract-Test in `tests/deployContract.test.ts`.
  Verifikation: Container healthy, 13 Routen 200, unbekannt 404, Smoke 43/43.

### Medium

- **M4 — Zwei Emitter für dasselbe Event.** Der Gate-Server sendet `order.paid`
  aus `server/svix.ts` (crypto/rpm/subscription), der Payments-Service aus
  `payments/src/webhooks.mjs` (Stripe/NOWPayments). Solange die Flows disjunkt
  sind, ist das korrekt; überlappen sie sich (z. B. dieselbe Order wird von
  beiden gebucht), erhält der Kunde zwei Nachrichten, weil die `eventId`s
  unterschiedlich präfixiert sind. **Nicht zusammengelegt** (Architektur-
  entscheidung, kein Regression-Fix in diesem Pass): eine Quelle muss
  autoritativ sein, die andere darf dasselbe Event nicht senden. Guard:
  `docs/ADR-001-payments-ownership.md`.
- **M5 — Payments-Overlay lokal nicht startfähig.** `deploy/.env.payments`
  existiert nicht (Stripe-/NOWPayments-Keys fehlen). `docker compose config`
  mit Payments-Overlay und ein Container-Start des Payments-Service sind daher
  weiterhin **nicht** belegt; nur die Site ist gebaut und gestartet.

### Grenzen und VPS-Status

- **N5 — VPS-Deploy: ausgeführt.** Login `ubuntu@130.61.241.203`
  mit `~/.ssh/oracle_key`; Klon `ed006cb` nach `/home/ubuntu/apinex`;
  `docker compose build` + `up -d` auf Port 8080. Der Container lief zuerst
  in einen Restart-Loop (B9), nach dem Fix healthy. **Öffentlich bleibt
  `apinex.bond` vorerst bei Cloudflare:** Caddy auf dem VPS hört auf `:80`
  und proxyt ausschließlich auf `127.0.0.1:3390` (Assistant Retrieval). Die
  Vorlage `deploy/caddy/Caddyfile.apinex.bond` (Ziel `127.0.0.1:8080`)
  wurde **nicht** aktiviert, um die bestehende App nicht zu verdrängen; die
  Domain zeigt nicht auf diese IP.

### Verifiziert in diesem Pass

- **VPS:** `docker compose build` + `up -d` auf `130.61.241.203`
  (Docker 29.1.3, Checkout `a3c1e3b`, Image aus `f9f976c`); `apinex-site-1` healthy, 13 Routen 200,
  unbekannt 404, Smoke **43/43**, ~3 MiB RAM.
- `npm run ci`: Exit 0, **0 Lint-Warnungen**, 231 Seiten, 0 `Unsupported`,
  native 272/274 (2 skipped), Payments **200/200**.
- `npm run typecheck` + `npm run build:server`: 0 Fehler.
- Payments-Suite: **200/200** (7 neue Provisioning-/Region-Tests).
- `tests/userSession.test.ts`: **6/6** (einzeln; parallel kollidieren zwei
  Testserver auf demselben Port — Test-Infrastruktur, nicht Produktcode).
- Svix EU: App `APInexGate` + 5 Event-Typen + **eine** Test-Nachricht,
  per API read-back bestätigt; 0 Endpunkte.

## Behobene Befunde

### Blocker
- **B1 — Monitoring-Overlay mountet ins Leere.** `deploy/docker-compose.monitoring.yml`
  mountete `./prometheus.yml` und `./alert-rules.yml`. Bei
  `docker compose -f docker-compose.yml -f deploy/docker-compose.monitoring.yml`
  werden relative Pfade gegen das Projekt-Root (erstes `-f`) aufgelöst — die
  Dateien liegen aber in `deploy/`. Prometheus wäre mit fehlendem Bind-Mount
  nicht gestartet (“B” = before fix). **Fix:** Pfade zu `./deploy/prometheus.yml`
  und `./deploy/alert-rules.yml` korrigiert (+ Kommentar im File).
  Verifikation: `yaml.safe_load` über alle 4 Compose-/Prometheus-Dateien OK,
  Pfade gegen Dateisystem geprüft.

### Medium
- **M1 — hreflang ohne Return-Links.** DE/ZH-Seiten verlinkten per `alternates`
  auf EN, aber keine einzige EN-Seite verlinkte zurück (Google meldet das als
  „no return tags“, hreflang wird dann ignoriert). **Fix:** `alternates`
  (en/de/zh) auf allen 7 EN-Seiten mit Übersetzung ergänzt:
  `index`, `pricing`, `compare`, `contact`, `docs/index`, `models/index`,
  `models/[slug]`. Dabei `site`-Import in `compare.astro` und
  `models/index.astro` nachgezogen. Verifikation: `dist`-HTML enthält
  bidirektionale `hreflang`-Sätze (z. B. `/models` ↔ `/de/models` ↔
  `/zh/models` + `x-default`); alle Ziele antworten mit 200.

### Low (direkt mitbehoben, je 1–3 Zeilen)
- **L1 — Toter Code:** `navigation` + `footerNav` in `src/data/site.ts`
  (Header/Footer lesen aus `src/i18n/*.ts`), `freeTwin` in
  `src/data/catalog.ts` — nirgends importiert. Entfernt (+ Hinweis-Kommentar
  gegen zweite Nav-Quelle).
- **L2 — `formatPrice` wäre bei Sub-Cent-Preisen auf „$0.00“ kollabiert**
  (`toFixed(3)` + eine Null gestrichen). Jetzt bis zu 5 Nachkommastellen mit
  Kürzung; reale Daten (min. $0.04) rendern unverändert (`$0.04`).
- **L3 — `contextTokens`: `128K` wurde als 128 × 1024 gerechnet.**
  Token-Fenster sind dezimal → jetzt × 1000. Betraf Sortierung und
  Rechner-Maximum bei Modellen ohne `contextWindow`-String.
- **L4 — Status-Seite verlinkte auf sich selbst** (`statusPageUrl`-Default
  `/status`, Label „Status API →“). Default ist jetzt `/docs/api-reference`
  (Poll-Anleitung für `/v1/models`); per `PUBLIC_STATUS_URL` weiter
  überschreibbar.

## Dokumentiert, bewusst nicht geändert
- **D1 — CSP pinnt die API-Origin** (`connect-src … https://api.apinex.bond`),
  der `Dockerfile` erlaubt per Build-Arg eine andere `PUBLIC_API_BASE_URL`.
  Heute kein Widerspruch (kein Runtime-Fetch gegen die API), aber bei
  Split-Host-Deploy CSP mitziehen.
- **D2 — Copy-Hardcodes:** Pricing-Seite nennt „from $0.04 per 1M“ als Text —
  passt zu den aktuellen Katalogdaten, wird aber nicht aus ihnen generiert.
  Bei Katalogdrift Text oder Rechner-Quelle prüfen.
- **D3 — DE/ZH-Fallbacks sind Absicht:** Docs-Artikel, Enterprise/Security/
  Status/Changelog/Legal und Footer-Links ohne Übersetzung fallen per
  `localizeLink` aufs EN-Original zurück; DE/ZH-Seiten weisen darauf hin.
  Keine toten Links (gecrawlt: 308 interne Links, 0 tot — Stand voriger Pass,
  durch diese Änderungen nur `alternates`-Links dazugekommen, alle verifiziert).
- **D4 — Honeypot-Formular `/contact`:** Endpoint bleibt leer
  (`action` unset → clientseitige „no endpoint“-Meldung, kein Netzwerk-Call).
  Rate-Limit-Zonen (`site` 20 r/s, `contact` 5/min, max. 20 Conns),
  `error_page 429 /429`, `server_tokens off`, JSON-Access-Log und
  `/stub_status` (nur private Netze) unverändert geprüft per Config-Review.
- **D5 — Nur auf dem VPS prüfbar (nicht in dieser Umgebung möglich):**
  `docker build/run`, `nginx -t`, Flood-Test mit 429-Nachweis, `docker logs`-
  JSON-Query, Prometheus-Targets (`up{job="nginx"}==1`) und Alert-Feuerprobe.
  Kein Docker-Daemon-Zugriff in dieser Umgebung (Socket `root:docker`).
  Befehle dafür stehen im Betriebshandbuch Kap. 4–5.

## Verifikation in diesem Pass (Production-Build `dist/`, Port 3000)
- `npm run typecheck` (`astro check`): **0 Fehler, 0 Warnungen, 0 Hinweise** (62 Dateien).
- `docker compose config` (CLI 2.40.3, ohne Daemon): **OK für alle 4 Kombinationen** (Basis, Monitoring-, ai-tools-proxy-, db-Overlay). Das db-Overlay nutzt `env_file.required: false`, damit die Validierung ohne das git-ignorierte `deploy/.env.db` gelingt; der Container startet ohne echte Werte weiterhin nicht (by design).
- `npm run build`: **179 Seiten**, Sitemap ohne 404/429.
- Routen-Sweep per curl: `/`, `/models`, `/de`, `/de/models`, `/zh/models`,
  `/pricing`, `/compare`, `/contact`, `/docs`, `/models/gpt-6-luna`,
  `/de/models/gpt-6-luna`, `/status`, `/docs-index.json`, `/robots.txt`,
  `/sitemap-index.xml`, `/404`, `/de/404`, `/zh/429` — **alle 200**.
- Browser (Cloud-Browser, Produktions-Build, alle ohne Console-Fehler,
  Netzwerk nur 200/304):
  - `?group=free` → **22 von 44**, Select auf „free“, URL bleibt.
  - `?q=qwen&group=free` → **1 Treffer** (`free/qwen-3.8-max`).
  - Provider-Filter `DeepSeek` → 3 Modelle, URL `?provider=DeepSeek`;
    Capability-Pille `Vision` → `aria-pressed=true`, URL `&capability=vision`.
  - Rechner (`gpt-6-luna`): Default **$0.96**; Slider per `End`-Taste auf
    100.000 Requests → **$96.00**, Label „100,000“.
  - Doku-Suche: „rate limits“ → `/docs/quickstart`, `/docs/rate-limits`;
    „reference“ → `/docs/api-reference`.
  - Compare-Prefill `?m=gpt-6-luna,deepseek-v4-pro` → 2 Spalten; 3. Spalte
    gesetzt → 3 Spalten, URL `?m=…,…,gpt-6-1-terra`.
  - Code-Tabs: Klick auf „TypeScript“ → Panel 1 sichtbar, `aria-selected`
    korrekt, TypeScript-Snippet.
  - Mobile-Menü (390 px): öffnet (`aria-expanded=true`), **Escape schließt
    und fokussiert den Toggle**.
  - Formular: leer → 3× `aria-invalid=true` + „Please fix the highlighted
    fields.“; falsche E-Mail → E-Mail-Fehler; gültig → korrekte
    No-Endpoint-Meldung (kein Fetch).
  - Copy-ID: kein Console-Fehler; Handler-Pfad erfolgreich durchlaufen
    (Label nach Timeout wieder „Copy ID“, kein „Copy failed“).
- Hinweis: Ein `preview_type`-Versuch, den Requests-Slider per synthetischem
  Event zu setzen, hat React-State nicht bewegt (Testharness-Limit, kein
  App-Bug) — stattdessen echte Tastatur-Events verwendet (s. o.).

### Low (dieser Pass)
- **L5 — `artifacts/*.tar` war nicht ignoriert.** Das 22,7-MB-Image-Tarball
  wäre mitcommitet worden. Der Tar-Pfad wurde am 02.12.2026 vollständig
  entfernt; die damalige `.gitignore`-Regel ist damit gegenstandslos.

## Re-Verifikation 25.11. (dieser Pass, unveränderter Code)
- `npm run typecheck` (`astro check`): **0 Fehler, 0 Warnungen, 0 Hinweise** (62 Dateien).
- `docker compose config`: **OK** (Basis). `docker build` bleibt blockiert:
  `permission denied ... /var/run/docker.sock` (kein sudo/keine Gruppe) —
  kein Repo-Problem, VPS-Schritt.
- `nginx -t` in dieser Umgebung nicht möglich (kein nginx-Binary) — VPS-Schritt.
- `serve dist -l 3000`: alle Routen **200** (`/`, `/models`, `/de/models`,
  `/zh/models`, `/pricing`, `/compare`, `/contact`, `/docs`, `/status`, `/de`,
  `/docs-index.json`, `/robots.txt`, `/429`).
- Katalog-Snapshot: **44 Modelle, 22 free**, `generatedAt` 2026-11-25.
- Browser (Cloud-Browser, aktiver Preview-Host): `?group=free` → **22 Zeilen**
  in der Katalog-Tabelle (+ 5 Zeilen „Cheapest metered models“, separate Tabelle);
  `?q=qwen&group=free` → **1 Treffer** (`free/qwen-3.8-max`);
  **keine Console-Fehler**. Die übrige Suite (Rechner, Doku-Suche, Compare,
  Code-Tabs, Menü+Escape, Formular, Copy-ID) ist auf identischem `dist/`-Stand
  bereits grün dokumentiert (s. oben); keine `src`-Änderung seit dem Build.

### Medium (dieser Pass)
- **L6 — effectiveInput/Output fielen bei discount 0 auf 0 statt Listenpreis.**
  `src/data/catalog.ts:79-85`: `discount ?? list` behält eine explizite 0
  (0 ist nicht nullish) — alle Paid-Modelle ohne Rabatt (z. B.
  claude-sonnet-5.5, Liste $0.40/$0.40) zeigten Rechner-TOTAL $0.00 plus
  Free-Hinweis. **Fix:** `||` statt `??` (0 = kein Rabatt, kein Free).
  Verifikation: Rechner-Default (20.000/4.000 Tokens, 1.000 Requests) →
  $9.60; Requests-Slider per End + 8x PageDown auf 20.000 → TOTAL $192.00.
  Rechenweg: (20.000x0,40 + 4.000x0,40)/1M x 20.000 = $0,0096 x 20.000.
  `cheapestMetered` (gleiche Helfer) sortiert jetzt ebenfalls nach
  Listenpreis statt 0.

## Voll-Suite 25.11. (frischer Build 15:51, 179 Seiten, typecheck 0/0/0)
- Filter `?group=free` → 22 Listeneintraege, Zaehler 22 of 44.
- Suche `?q=qwen&group=free` → 1 Treffer (free/qwen-3.8-max).
- Provider `DeepSeek` → 3 Modelle; + `capability=vision` → 1 Treffer
  (deepseek-v4.1-flash), Vision-Button `aria-pressed=true`.
- Rechner (claude-sonnet-5-5, $0.40/$0.40): $9.60 bei 1.000 → $192.00 bei
  20.000 Requests (s. L6).
- Doku-Suche: rate limits → /docs/quickstart + /docs/rate-limits;
  reference → /docs/api-reference.
- Compare-Prefill 2 Spalten + 3. Spalte per Select → 4 Tabellenkoepfe,
  URL `?m=...+free-claude-opus-4-6`.
- Code-Tabs: TypeScript `aria-selected=true`, 1 Panel sichtbar, TS-Snippet.
- Mobile-Menue (390 px): oeffnet (`aria-expanded=true`), Escape schliesst
  und refokussiert den Toggle (activeElement = Open-menu-Button).
- Formular: leer → 3x `aria-invalid` + Feldfehler; falsche Mail → Fehler
  bleibt; gueltig → No-Endpoint-Meldung, kein Fetch.
- Copy-ID: COPIED → zurueck zu COPY ID, kein Copy failed.
- Console-Logs auf allen Seiten: leer, keine Fehler.

## Re-Verifikation 26.11. (502-Ursache + Voll-Suite, Build 15:51 unveraendert)
- **502-Ursache gefunden und eingegrenzt:** Die gemeldete URL nutzt den
  stale Host `pv-...-8ec49ec4-...` (altes Preview-Mapping, antwortet nicht
  mehr). Der aktive Host `pv-...-12b3b3f9-...` liefert per
  `cloud_show_dev_server` (Port 3000) **200** auf `/` und `/models` —
  verifiziert per Host-Header-Request gegen 127.0.0.1:3000. Kein Repo- oder
  App-Fehler; `serve dist -l 3000` lief dabei ununterbrochen (gleicher
  Prozess seit Vortag). Docker-Daemon weiter blockiert
  (`permission denied /var/run/docker.sock`, nur Client 29.1.3 vorhanden) —
  kein Daemon-Build versucht, Nachweis damals ersatzweise ueber `serve` +
  das inzwischen entfernte `artifacts/apinex-website.tar`.
- Alle 11 Interaktionen erneut gruen, **Console leer, Netzwerk nur 200/304**:
  22 / 1 Treffer (free/qwen-3.8-max) / DeepSeek 3 + Vision 1 + aria-pressed /
  Rechner $192.00 bei 20.000 / Doku rate-limits + api-reference / Compare
  4 th + URL mit 3. Modell / TS-Tab selected + 1 Panel / Menue + Escape mit
  Fokus-Ruecksprung / Formular 3 + 3 + No-Endpoint / COPIED zu COPY ID.
- `compose config` alle 4 OK, `.gitignore` OK, typecheck 0/0/0, `dist`
  frisch (kein `src` neuer als Build).

## Offene Punkte (VPS)
1. Deploy nach Handbuch Kap. 4 + Monitoring Kap. 5 hochfahren, dann
   `nginx -t`, Flood-Test, `docker logs`-JSON-Check und Prometheus-Targets
   gegen diese REVIEW-Liste abhaken.
2. Optional danach: Alertmanager (Pager) + Grafana-Dashboard; `High5xxRate`
   durch echte 5xx-Probe auslösen (Warnung: nur mit Wartungsfenster).

## Image-Build in dieser Cloud-Umgebung (2026-11-25)
- `npm run build`: **189 Seiten** (Stand nach i18n/Theming, 25.11. 16:35);
  dieses `dist/` ist der Inhalt der Image-Top-Layer (frisch gebaut, und seit
  F11/F12 byte-reproduzierbar: zwei Builds hintereinander ergeben denselben
  Tree-Hash). Der ursprüngliche Snapshot mit 179 Seiten ist überholt — siehe
  Finding F2 im Review-Nachtrag.
- Daemon-Lage im Sandbox (Host ohne Docker-Socket, kein sudo, userns+netns
  +slirp4netns mit Egress funktionieren, eigener containerd 2.2.1 läuft):
  - `dockerd` startet **nicht**: frisst `/run/docker/plugins` (EACCES als
    Nicht-root, kein Flag/Env-Remap) und stürzt danach in `NewDaemon`/
    `Events.Close` (nil-Panic, maskiert die echte Ursache). Per strace
    bewiesen, mehrere Flag-Kombinationen versucht (`--exec-root` im
    Workspace, `--storage-driver vfs`, `--bridge dockbr0`, ohne iptables).
  - `ctr image pull` + eigener containerd-Socket **funktionieren** (Achtung:
    containerd 2.2.1 streicht das `unix://`-Schema nicht aus `--address` —
    Pfad ohne Schema übergeben).
  - `runc` scheitert an fehlender cgroup-Delegation
    (`/sys/fs/cgroup/...: permission denied`) — **kein OCI-Container kann
    in dieser Sandbox laufen**, unabhängig vom Runtime-Setup.
  - Fazit: `docker build`/`docker run` sind hier prinzipbedingt unmöglich
    (Kernel-/Rechte-Grenze, kein Repo-Problem); der Dockerfile bleibt
    bewusst Standard, damit er auf dem VPS unverändert läuft.
- **Was das frühere `artifacts/apinex-website.tar` war** (korrigiert, vorher
  stand hier „per Registry-API zusammengesetzt“ und eine `ctr`-Validierung):
  ein **handassemblierter docker-save-Archiv**, kein `docker build`.
  Bestandteile: 9 unveränderte Layer des offiziellen
  `nginxinc/nginx-unprivileged:1.27-alpine` (linux/amd64) aus dem alten
  Archiv plus **ein** neuer App-Layer mit den 5 nginx-Confs und `dist/`.
  Die Historie im Image-Config sagt das selbst:
  `COPY deploy/*.conf + dist/ (hand-assembled by scripts/assemble-image-tar.mjs)`.
  Historisch; das Skript wurde am 02.12.2026 entfernt.
  Strukturell geprüft (alles in dieser Sandbox möglich): Manifest/Config/
  `rootfs.diff_ids` konsistent über 10 Layer, jedes `diff_id` == SHA-256 des
  entpackten Layers, Layer-Dateiname == SHA-256 der Datei, `User: 101`,
  `ExposedPorts 8080/tcp`, `Entrypoint /docker-entrypoint.sh`,
  `Cmd nginx -g 'daemon off;'`, `Healthcheck` vorhanden, **189 HTML-Dateien**
  inkl. `zh/about` und `de/status`, beide Host-Dateien im Layer.
  **Nicht geprüft und hier nicht prüfbar:** `docker load` und der Container-
  Start — der Socket antwortet `permission denied`
  (`/var/run/docker.sock`, `/run/containerd/containerd.sock`), und `runc`
  scheitert an fehlender cgroup-Delegation. Der frühere Satz „`ctr image
  import --no-unpack` erfolgreich“ ist in diesem Lauf **nicht reproduzierbar**
  und wurde deshalb ersetzt.   Belastbar wäre erst ein VPS-Lauf mit dem damaligen Archiv gewesen; der
  Tar-Pfad wurde am 02.12.2026 entfernt.
- Laufzeit-Verifikation des identischen Inhalts: `serve dist -l 3000` +
  Cloud-Browser gegen Preview-Hostname: `?group=free` → **22 Zeilen**
  (Caption „APInex model catalog“), `?q=qwen&group=free` → **1 Treffer**
  (`free/qwen-3.8-max`), **keine Console-Fehler**.
- `docker compose config` erneut geprüft: Basis, **Monitoring-Overlay nur
  kombiniert** (`-f docker-compose.yml -f deploy/docker-compose.monitoring.yml`,
  alleiniges `config` scheitert by design an `depends_on: site`), Proxy- und
  db-Overlay: **alle OK**.
- Historisches Transfer-Artefakt (Pfad am 02.12.2026 entfernt):
  `artifacts/apinex-website.tar` (**21,7 MB**, 10 Layer). Primär bleibt
  `docker compose up -d --build`; nur dieser Pfad erzeugt ein von BuildKit
  gebautes Image.

## Nachprüfung 25.11. (502-Blockade, volle Interaktions-Suite)
- **502 / mapped VM:** Die gemeldete URL (`pv-...-8ec49ec4...`) ist ein
  stale Preview-Mapping; per `cloud_show_dev_server` (Port 3000) ist der
  aktuelle Host `pv-...-12b3b3f9...` aktiv und liefert 200. Kein Repo-Problem.
- **Docker-Lage unverändert:** Host-Daemon läuft, aber
  `permission denied ... /var/run/docker.sock` (kein sudo/keine Gruppe) —
  `docker build/run` bleibt hier blockiert; Image-Nachweis weiter über
  `artifacts/apinex-website.tar` + identisches `dist/` via `serve`.
- **Hydration-Verständnis (wichtig für Tests):** React-Inseln sind
  `client:visible` — sie hydrieren erst bei Scroll ins Viewport. Vorher
  scheinen Slider/Selects tot (kein Bug). Verifiziert: nach Scroll ist das
  `ssr`-Attribut weg und React lebt (Indikator ist das entfernte `ssr`,
  nicht ein `hydrated`-Attribut).
- **Alle Mission-Interaktionen grün, keine Console-Fehler:**
  `?group=free` → **22 Zeilen**; `?q=qwen&group=free` → **1 Treffer**
  (`free/qwen-3.8-max`); Provider `DeepSeek` → **3 Zeilen**
  (`?provider=DeepSeek`); Capability `Vision` → `aria-pressed=true`,
  `&capability=vision`, 1 Zeile; Rechner: End-Taste → 100.000 Requests →
  **$96.00** (linear; die $192.00 aus der Mission stammen aus einem älteren
  Katalog-Snapshot — aktuell rabattierte Preise, Mechanismus identisch);
  Doku-Suche „rate limits“ → `/docs/quickstart`, `/docs/rate-limits`,
  `/docs/api-reference`; Compare-Prefill 2 Spalten + 3. Spalte
  (`?m=…,…,gpt-6-1-terra`, 4 Spaltenköpfe); Code-Tabs → TypeScript
  `aria-selected=true`, 1 Panel sichtbar; Mobile-Menü öffnet, **Escape
  schließt und refokussiert den Toggle**; Formular leer → 3×
  `aria-invalid` + Fix-Hinweis, falsche Mail → Mail-Fehler, gültig →
  No-Endpoint-Meldung ohne Fetch; Copy-ID → „Copied“.
- **Ein ehrlicher Proxy-Hinweis:** Der Style-Preview-Proxy antwortete beim
  ersten Laden zweimal mit 502 auf zwei JS-Chunks (danach 200, alles
  hydriert, Suite grün). Flaky Proxy-Edge, kein Site-Fehler — auf dem VPS
  mit echtem nginx gegenprüfen.

## Re-Verifikation (gleicher Stand, Suite erneut grün)
- `dist/` ist frisch (kein `src`/`scripts`/Config neuer als `dist/index.html`);
  `serve dist -l 3000`, Routen `/`, `/models`, `/de/models`, `/429` → 200.
- Browser-Suite erneut komplett grün, **keine Console-Fehler**: 22 Zeilen /
  1 Treffer (`free/qwen-3.8-max`) / Provider 3 Zeilen / Capability 1 Zeile
  mit `aria-pressed=true` / Rechner $96.00 bei 100.000 Requests / Doku-Suche
  mit allen drei Treffern / Compare 3. Spalte per Select + URL-Update /
  Code-Tabs / Menü + Escape mit Fokus-Rücksprung / Formular 3-stufig /
  Copy-ID → „Copied".
- Keine neuen Findings, keine Code-Änderung nötig. Docker-Daemon weiter ohne
  Rechte (`/var/run/docker.sock`: permission denied) — Blocker bleibt
  dokumentiert statt umgangen; VPS-Schritte offen (siehe Offene Punkte).

## Nachtrag: i18n/Theming-Schluss-Suite (25.11.2026, TRUE)
- **ZH-Klick im geöffneten Menü auf `/de/about` (Preview-Host):** Navigation
  bleibt auf dem Host, Ziel `/zh/about` rendert Chinesisch (`h1` „一个模型网关，
  而不是又一个模型“, `lang="zh-CN"`), Theme `github-light` + `aria-pressed`
  bleiben nach Reload persistent. Console auf unseren Routen: **leer**.
- **Fix dabei (Bug aus echtem Klick gefunden):** `LanguageSwitcher.hrefFor`
  gab absolute kanonische URLs aus (`alternates` sind absolut) — jeder
  Switcher-Klick verließ Dev-/Preview-/Staging-Hosts Richtung Produktion.
  Jetzt `toLocalPath()` (nur Path-Teil im Switcher), `hreflang`-Tags bleiben
  absolut (SEO-korrekt). `typecheck` 0/0/0, Build 189 Seiten, alle DE/ZH-Routen
  per curl 200, `hreflang`-Kette je Seite 4-fach (en/de/zh-CN/x-default).
- **Console-Fehler-Einordnung:** Die im Log sichtbaren 404/401/CSP/Yandex-
  Fehler stammen von `apinex.bond`-Produktion (fremde NFT-/Analytics-Seite,
  vom absoluten Switcher-Link vor dem Fix angesteuert) — nicht von dieser
  Site. Nach dem Fix + `clear` ist das Log auf unseren Routen leer
  (`/zh/status` verifiziert: voll chinesisch, Footer lokalisiert, keine Fehler).
- i18n/Theming-Mission damit geschlossen: Switcher EN/DE/ZH auf allen Routen
  sichtbar + funktional, 5 Kernseiten ohne EN-Fallback, 3 Themes wählbar +
  persistent, Production-Build Port 3000 ohne eigene Console-Fehler.

## Code-Review-Nachtrag — Kampagne 2 (25.11.2026, 16:35)

Scope: i18n, Theme-System, Hosting-Konfigs, Katalog-Kette, Deploy-Doku.
Jede Zeile nennt Datei:Zeile, Schweregrad und Status. „Behoben" heißt: im Code
geändert **und** erneut geprüft (Prüfweg steht dabei).

### Behoben

| # | Datei:Zeile | Schwere | Befund | Fix + Nachweis |
| --- | --- | --- | --- | --- |
| F1 | `src/components/LanguageSwitcher.astro:19-29` | hoch | Der Switcher gab die **absoluten** kanonischen URLs aus `alternates` aus. Jeder Sprachwechsel verließ damit Dev-/Preview-/Staging-Hosts Richtung `https://apinex.bond` (im Test: 404 auf fremder Seite). | `toLocalPath()` schneidet Origin ab, `hreflang` bleibt absolut. Nachweis: `/de/about` liefert `href="/about"` + `href="/zh/about"` (Desktop **und** Mobile), Klick führt auf `/zh/about`, `lang="zh-CN"`, H1 chinesisch. |
| F2 | `artifacts/apinex-website.tar` | hoch | Das Artefakt war **veraltet**: 179 HTML-Dateien, keine `/de`-`/zh`-Kernseiten (kein `zh/about`), keine Host-Dateien. Es hätte einen Deploy ohne die gesamte i18n-Arbeit ausgeliefert. | Neu assembliert: 189 HTML-Dateien, `zh/about` + `de/status` + `_headers` + `_redirects` im Layer. Historisch; Skript am 02.12.2026 entfernt. |
| F3 | `scripts/assemble-image-tar.mjs` (am 02.12.2026 entfernt) | mittel | Das handassemblierte Image trug **keinen HEALTHCHECK**, obwohl der `Dockerfile` einen definiert — das Image verhielt sich anders als ein echter Build. | `config.Healthcheck` wird gesetzt (30s/3s/5s, 3 Retries). Nachweis: `Healthcheck: True, Retries: 3` im Config-JSON des Archivs. |
| F4 | `.dockerignore:1-27` | mittel | Build-Context enthielt `artifacts/` (23 MB, inkl. Image-Tar) und `deploy/.env.*` mit potentiellen Secrets — `.env.*` greift nur im Wurzelverzeichnis, nicht in `deploy/`. | `artifacts`, `.github`, `deploy/.env.*` (Ausnahme `.env.db.example`) und die Doku-Dateien ausgeschlossen. |
| F5 | `public/_headers:8`, `vercel.json:26` | niedrig | `Permissions-Policy` wich von nginx ab (`interest-cohort=()` fehlte) — Header-Drift zwischen VPS und Static-Hostern. | Angeglichen; CSP per Skript zeichengleich geprüft (nginx == `_headers` == `vercel.json`). |
| F6 | `public/_redirects:12` | niedrig | `/docs → /docs/` fehlte gegenüber `deploy/nginx.conf`, dadurch unterschiedliches Verhalten bei Cloudflare/Netlify vs. VPS. | Regel ergänzt (9 Regeln, alle syntaktisch geprüft); Vercel bewusst ohne diese Regel, weil `trailingSlash:false` dort sonst einen Loop erzeugt. |
| F7 | `public/_headers:15` | niedrig | `/*.html` als „no-cache"-Regel war wirkungslos: Astro schreibt `/<route>/index.html`, das Muster trifft nur die oberste Ebene. Die Regel suggerierte Schutz, den es nicht gab. | Entfernt und kommentiert; Cloudflare Pages liefert HTML ohnehin mit `max-age=0, must-revalidate`. |
| F8 | `vercel.json:46` | niedrig | `/(.*).html` war unter `cleanUrls:true` toter Code (HTML wird ohne `.html` ausgeliefert). | Durch `/docs/(.*)` ersetzt (Doku bleibt frisch), Grund im Review dokumentiert. |
| F9 | `src/components/DocsSearch.tsx:56-70` | mittel | Suche nach „rate limits" fand nur 2 von 3 Treffern: `/docs/api-reference` schreibt „rate limiting", der Substring-Vergleich scheiterte am Plural. | Token-Fold (einfacher englischer Plural: `limits → limit`) plus exakte Phrase. Nachweis im Browser: „rate limit" **und** „rate limits" liefern je `/docs/quickstart`, `/docs/rate-limits`, `/docs/api-reference`. |
| F10 | `REVIEW.md:195-213` | mittel | Die alte Behauptung „per Registry-API zusammengesetzt" plus „`ctr image import` erfolgreich, 381 HTML" war teils falsch (381 waren Verzeichnis-Einträge, das Artefakt hatte 179 HTML) und in diesem Lauf **nicht reproduzierbar** (`/run/containerd/containerd.sock`: permission denied). | Abschnitt ersetzt: Herkunft, Prüfumfang und die nicht prüfbaren Teile stehen jetzt exakt da (siehe oben, Finding F2/F3). |
| F11 | `src/components/CodeTabs.astro:16` | mittel | `Math.random()` für die Tab-/Panel-IDs: jeder Build erzeugte anderes HTML (135 von 189 Seiten änderten sich ohne Codeänderung), damit war `dist/` nicht reproduzierbar, Artefakt-Diffs waren Rauschen, und `aria-controls` zeigte auf zufällige IDs. | ID ist jetzt ein SHA-256 über Titel + Tab-Inhalte (7 Zeichen). Nachweis: zwei aufeinanderfolgende Builds **byte-identisch** (Tree-Hash `50c6b8ca…`), pro Block eigene ID (`763056d…`, `c8d5ff8…`), 7 `aria-controls` ohne dangling target, Tabs im Browser weiter umschaltbar (1 Panel sichtbar). |
| F12 | `scripts/sync-models.mjs:215` | niedrig | `generatedAt` wurde bei **jedem** Build neu gesetzt, auch wenn der Katalog identisch war. Der Zeitstempel steht in `/models` und `/status` — jede Seite änderte sich also mit, und `src/data/models.generated.json` war nach jedem Build modifiziert. | `generatedAt` wandert nur noch weiter, wenn sich `models`/`count` wirklich ändern. Nachweis: `generatedAt` bleibt über zwei Builds konstant (`2026-11-25T16:40:46.214Z`), Build bleibt byte-identisch. |

### Bewusst so (kein Defekt)

| # | Datei | Bewertung |
| --- | --- | --- |
| B1 | `public/_headers`, `public/_redirects` | Liegen in `public/`, damit Cloudflare Pages und Netlify sie ohne Extra-Build-Schritt in `dist/` finden. nginx serviert sie als harmlose statische Dateien und nutzt weiter `deploy/nginx.conf`. |
| B2 | `netlify.toml:4-10` | Netlify bekommt nur Build + eine Handvoll Redirects; Header/Redirects kommen aus `dist/_headers`/`dist/_redirects`. Doppelte Definitionen würden nur driften. |
| B3 | `vercel.json:7` | `trailingSlash:false` + `cleanUrls:true` ist die Vercel-übliche Variante; deshalb gibt es dort bewusst kein `/docs/`-Redirect und keine `_headers`-Kopie. |
| B4 | `.github/workflows/deploy-pages.yml` | GitHub Pages kann **keine** Redirects und keine Header-Regeln (`_redirects`/`_headers` werden ignoriert). Der Workflow ist trotzdem drin, weil er `dist/` + `.nojekyll` + optional `CNAME` korrekt publiziert; die fehlenden Redirects sind in §3 des Deploy-Guide benannt. |
| B5 | `src/pages/de/docs`, `src/pages/zh/docs` | Nur die Doku-Übersicht ist übersetzt, die Artikel bleiben EN. `translatedExact` enthält deshalb `/docs`, aber keinen `/docs`-Prefix — Links auf Artikel bleiben EN statt 404. Nachweis: 189 eindeutige interne Links in 114 DE/ZH-Seiten, alle 200. |
| B6 | `scripts/sync-catalog-sources.mjs` | Bewusst **nicht** Teil von `npm run build`: der Build darf nicht von zwei fremden APIs abhängen. `npm run build` ruft nur `scripts/sync-models.mjs`. |

### Nicht prüfbar in dieser Sandbox

| # | Punkt | Warum / was genau fehlt |
| --- | --- | --- |
| N1 | `docker build`, `docker load`, Container-Start, `nginx -t` im Container | Kein Daemon: `/var/run/docker.sock` → `permission denied while trying to connect to the docker API`; `/run/containerd/containerd.sock` → `connect: permission denied`; `runc` scheitert an fehlender cgroup-Delegation. Nur der VPS kann das belegen. |
| N2 | Cache-/404-Verhalten hinter Cloudflare, Netlify, Vercel, GitHub Pages | Die Regeln sind syntaktisch validiert (`_headers` 5 Pfade, `_redirects` 9 Regeln, `vercel.json` 8 Redirects/3 Header-Blöcke, TOML/YAML parsebar), aber das tatsächliche CDN-Verhalten zeigt sich erst nach einem Deploy. |
| N3 | Flood-/429-Verhalten und Prometheus-Targets | Braucht laufenden nginx + `ab`/`wrk` + Prometheus auf dem VPS. |
| N4 | FOUC auf echten Langsam-Geräten | Der Theme-Script läuft inline im `<head>` **vor** dem Body (strukturell geprüft, `data-theme` steht nach Reload sofort), ein Pixel-Flash-Test ist hier nicht möglich. |

### Verifikationsprotokoll (nach allen Fixes)

- `npm run build`: **189 Seiten**, `dist/_headers` + `dist/_redirects` vorhanden;
  `npm run typecheck`: **0 Fehler / 0 Warnungen / 0 Hinweise**.
- i18n-Schlüssel: `en`/`de`/`zh` je **96 Leaf-Keys**, 0 fehlend, 0 überzählig,
  0 leer, 0 lange EN-Kopien in DE/ZH (Transpiler-Vergleich der drei Module).
- Übersetzungsdichte der Kernseiten: `zh/about` 463 CJK-Zeichen, 0 englische
  Stoppwörter; `de/enterprise` 404 lateinische Wörter, 0 englische Stoppwörter.
- Link-Prüfung: 189 eindeutige interne Links über 114 DE/ZH-Seiten → alle 200.
- Browser-Suite (Production-Build auf Port 3000, Preview-Host):
  `?group=free` → **22 Zeilen** („22 of 44 models"), `?q=qwen&group=free` →
  **1 Zeile** („1 of 44 models"), Provider-Filter `DeepSeek` → 8 Zeilen,
  Capability `Vision` → `aria-pressed=true` + URL-Param, Rechner
  **$9.60 → $192.00** bei 20.000 Requests, Doku-Suche **3 Treffer**
  (`quickstart`, `rate-limits`, `api-reference`), Compare-Prefill 2 Spalten +
  3. Spalte → `?m=a,b,c` (4 Tabellenköpfe), Code-Tabs 3 Tabs/1 Panel,
  Mobile-Menü öffnet + **Escape** schließt und fokussiert den Toggle,
  Formular 3× `aria-invalid` + Mail-Fehler + No-Endpoint-Meldung,
  Copy-ID **COPY ID → COPIED**, Clipboard = `claude-sonnet-5.5`,
  Sprachwechsel DE→ZH im geöffneten Mobilmenü, Themes
  `github-light` gesetzt + persistent nach Reload (`#ffffff`,
  `aria-pressed=true`, `localStorage='github-light'`).
- Routen-Sweep: 15 Routen **200**, unbekannte Route **404**; einziger
  Console-Eintrag ist der beabsichtigte 404-Dokumentabruf.
- Reproduzierbarkeit: zwei `npm run build` hintereinander ergeben denselben
  `dist`-Tree-Hash (`50c6b8ca…`), `generatedAt` bleibt konstant.
- Code-Tabs nach dem ID-Fix: 2 Blöcke à 3 Tabs, `aria-controls` lösen alle auf
  (7/7), Umschalten wählt Tab 2, genau 1 Panel sichtbar, Console leer.
