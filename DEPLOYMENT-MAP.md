# Deployment map — which host serves what (canonical)

Stand: 2026-12-28. Dies ist die eine Seite, die den Deploy-Zustand von
APInexGate zusammenfasst. Die bestehenden Runbooks (`DEPLOYMENT.md`,
`DEPLOY-GUIDE.md`, `DEPLOY-PAGES.md`, `DEPLOY-READY.md`, `VPS-*.md`) bleiben
Detail- und Historie-Dokumente; bei Widerspruch gilt diese Seite.

## Übersicht

| Ziel | Rolle | Ausgelöst durch | Status |
| --- | --- | --- | --- |
| **Cloudflare** (`apinex.bond`, `www.apinex.bond`) | **Produktion** für die Marketing-Site | Cloudflare Pages / Zone, nicht aus diesem Repo heraus | live, HTTP 200, `Server: cloudflare`, Canonical `https://apinex.bond/` |
| **GitHub Pages** (`hermanthegerman88.github.io/APInexGate/`) | Build-Deploy, **kein nutzbarer Spiegel** | `.github/workflows/deploy-pages.yml` bei Push auf `main` | Build und Deploy laufen durch, die Startseite antwortet 200 — die Site ist unter dem Projektpfad aber nicht benutzbar: Links und Assets sind root-relativ (`/_astro/…`, `/favicon.svg`), `astro.config.mjs` setzt kein `base: '/APInexGate/'`, und der Workflow liefert keins. Nicht als Fallback einplanen |
| **VPS (Docker/nginx)** (`130.61.241.203`) | Staging-Container, später möglicher Cutover | `docker compose up -d --build` auf dem VPS | Container `apinex-site-1` auf `127.0.0.1:8080` healthy; **nicht** öffentlich, `apinex.bond` zeigt nicht dorthin |
| **Netlify** | Alternative, nicht im Einsatz | `netlify.toml` | Konfiguration vorhanden, kein Deploy nachweisbar |
| **Vercel** | Alternative, nicht im Einsatz | `vercel.json` | Konfiguration vorhanden, kein Deploy nachweisbar |

## Was das für Änderungen bedeutet

- **Produktion ist Cloudflare.** Wer die öffentliche Site ändert, ändert sie
  hier im Repo; Cloudflare baut aus `main`.
- **GitHub Pages ist ein Spiegel.** Er hat weder `_redirects` noch `_headers`
  (GitHub Pages wertet beides nicht aus) und deshalb keine Legacy-Redirects
  und keine CSP. Er dient zur Preview und als Fallback.
- **Der VPS ist noch nicht öffentlich.** Ein Cutover ist ein eigenes,
  umkehrbares Fenster und steht in `docs/CUTOVER-PLAN.md`.
- **Netlify und Vercel sind Optionen**, keine aktiven Deploys.

## CI und Deploys

- `.github/workflows/ci.yml` läuft auf Push auf `main`/`master` und auf PRs:
  `npm ci`, `npm ci` in `payments/`, dann `npm run ci`
  (Lint → Gate-Build → Astro-Site-Build → Unit-Tests → Payments-Tests).
- `.github/workflows/deploy-pages.yml` läuft auf Push auf `main` und per
  `workflow_dispatch`. Voraussetzung: Repo → Settings → Pages → Source
  „GitHub Actions" (der Workflow kann das Site anlegen nicht selbst).
- Die Site-Builds backen `PUBLIC_SITE_URL` (Default `https://apinex.bond`)
  als Canonical in das HTML. Der GitHub-Pages-Spiegel hat deshalb bewusst die
  Produktions-URL als Canonical; sein eigenes `github.io`-URL steht nirgends
  als Canonical.

## Was heute nicht automatisch passiert

- Kein automatischer Deploy auf Cloudflare oder den VPS aus diesem Repo.
- Kein Entfernen von Netlify-/Vercel-Konfiguration — die Dateien schaden nicht.
