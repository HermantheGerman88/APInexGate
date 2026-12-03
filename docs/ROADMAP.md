# Follow-up Roadmap

Stand 03.12.2026. Deploy, Development-Svix und Monitoring sind eingerichtet;
Svix-**Production**, Payments und der öffentliche Cutover sind bewusst offen.
Die folgenden Punkte sind **nicht** im selben Fenster umgesetzt.

## Jetzt entschieden / vorbereitet

| Punkt | Status |
| --- | --- |
| Öffentlicher Cutover | **Plan fertig**, Ausführung wartet auf Cloudflare-/Oracle-Zugang: `docs/CUTOVER-PLAN.md`, `deploy/caddy/Caddyfile.cutover.example` |
| Sprache EN | bereits Default (`/` = EN, `/de`, `/zh`); keine Codeänderung nötig |
| Themes | `orbita`, `dracula`, `solar` zusätzlich zu APInex/GitHub dark/GitHub light |
| Beszel | VPS + Podman verbunden; Add-System-Skript und Proxy in `deploy/beszel/` |
| Svix | **Development** mit App, 5 Event-Typen und 1 Testnachricht; **Production** braucht einen `sk_…`-Key (Key-Datei-Label `SVIX_PROD_API_KEY`, Container-Variable bleibt `SVIX_API_KEY`) |
| OpenRouter MCP | `.mcp.json` + Anleitung `docs/OPENROUTER-MCP.md`; OAuth-Login bleibt clientseitig |

## Als Nächstes (wenn Cutover kommt)

1. **Payments deploy** — braucht `deploy/.env.payments` (Stripe/NOWPayments)
   und `deploy/.env.db`; dann `WITH_PAYMENTS=1 ./deploy.sh`, `/api/payments/health`
   bodygleich prüfen, erst danach den Caddy-Handle aktivieren.
2. **Cutover ausführen** — Reihenfolge in `docs/CUTOVER-PLAN.md`; DNS-Record
   vorher exportieren, Caddyfile sichern, Rollback üben.
3. **Deploy-Doku konsolidieren** — eine kanonische `DEPLOY-READY.md` behalten;
   `VPS-DEPLOY.md`, `DEPLOYMENT.md`, `VPS-SETUP.md`, `VPS-CHECK.md`,
   `VPS-ERGEBNIS.md` auf Runbook/Historie reduzieren und gegenseitig verlinken.
   Akzeptanz: eine Statusquelle, keine widersprüchlichen Testzahlen.

## Danach (unabhängig)

4. **Preview-Check** — `npm run preview:site`, sechs Themes, EN/DE/ZH,
   Modellfilter und Rechner einmal im Browser durchgehen; Screenshots nur auf
   Wunsch.
5. **Modal-CSS extrahieren** — gemeinsame Dialog-/Overlay-Regeln aus den
   Gate-Seiten in eine Datei; keine visuelle Änderung, danach `npm run build:gate`.
6. **Gate-Smoke ergänzen** — `scripts/smoke-gate.mjs` für Login, `/v1/models`,
   `/pricing`, Admin-Redirect; in `deploy.sh` optional hinter `WITH_GATE=1`.
7. **Gate-Seiten splitten** — große Seitenmodule in Route + Komponenten
   aufteilen, erst nach dem Smoke-Netz; keine URL-/API-Änderung.
8. **Site-CI-Job** — eigener Job für `npm run build:site` + Smoke gegen
   `dist/`, damit ein Site-Bruch nicht erst im Docker-Build auffällt.
9. **Weitere Ideen** — Modellkatalog-Refresh gegen OpenRouter `list-models`,
   Beszel-Alerts für `apinex-site-1` (down/restart), Cloudflare-Cache-Purge nach
   Deploy, Statusseite um VPS-Health ergänzen.

## Nicht Teil dieses Auftrags

- DNS/Cloudflare-Änderung ohne ausdrückliche Freigabe.
- Payments-/DB-Deploy ohne echte Provider-Secrets.
- Beszel-Hub öffentlich exponieren (der VPS-Agent nutzt einen Reverse-Tunnel).
