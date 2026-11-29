# 2. API-Keys (APInexGate)

Stand: 29.11.2026. Vorlage: `.env.example` (wiederhergestellt + um alle
vom Code gelesenen Keys ergänzt). Echte Werte gehören in `.env`
(gitignoriert) — **nie in den Chat, nie ins Repo**.

## Pflicht

| Key | Wofür |
| --- | --- |
| `ADMIN_PASSWORD` | Login unter `/admin` (sicheres Passwort setzen, kein Default lassen) |

## Optional, je nach Feature

| Key | Wofür |
| --- | --- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | „Continue with Google" (alle drei oder keine) |
| `PROXY_FILE` | Datei mit Proxy-Credentials (Default `./proxy.txt`, gitignoriert) |
| `CORS_ORIGINS` | Erlaubte Frontend-Origins (Default localhost :5173) |
| `COOKIE_DOMAIN` | Domain für Auth-Cookies (leer = Host-only) |
| `MODELS_API` / `MODELS_TIMEOUT_MS` / `MODELS_FALLBACK_LIMIT` | Katalog-Sync (Default apinex.bond-Endpoint, 15 s, 60) |
| `OPENROUTER_MODELS_URL` / `LITELLM_COST_MAP_URL` | Katalog-Quellen |
| `PROMO_EVENT_COOLDOWN_MS` | Promo-Cooldown (Default 120000) |
| `SUBSCRIPTION_REMINDERS_ENABLED` | Erinnerungs-Mails (beliebig = ein) |
| `STATS_WORKER` | Statistik-Worker im Prozess (beliebig = ein) |

## Warnung

- `DEV_ADMIN_ACCESS_TOKEN` ist ein **Dev-Bypass** (`?? ''`). Niemals in
  Produktion setzen — das umgeht die Admin-Authentifizierung.

## Offen (nichts erfinden)

- Im Servercode stehen **keine** `STRIPE_*`- oder `NOWPAYMENTS_*`-Variablen.
  Bevor Zahlungs-Keys angelegt werden, `server/subscriptionPayments.ts`
  lesen und die tatsächlich gelesenen Namen hier nachtragen.
- **Svix:** `server/svix.ts` sendet `order.paid` fail-open (ohne Keys
  `disabled`, Fehler nur geloggt, Gutschrift nie blockiert). Verdrahtet in
  `server/crypto.ts` (topup), `server/subscriptionPayments.ts`
  (subscription), `server/rpmPlans.ts` (rpm). Vars: `SVIX_API_KEY` +
  `SVIX_APP_ID` (beide oder keine). E2E-Nachweis (`order.paid` bis ins
  Svix-Dashboard, App app_3Mj94GAeEsVvTFdTXqZazetNaql) steht aus — kein
  eigener Endpoint noetig, Testnachricht aus Gateway reicht.
