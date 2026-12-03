# ADR-001: Gehört das Geld dem Gate oder dem payments-Service?

- **Status:** Vorschlag / Entscheidungsvorlage — kein Code geändert, kein Commit, kein Deploy
- **Datum:** 2026-12-02
- **Kontext:** Native Gate (`D:\APInexGate`, Fastify + SQLite) und separater `payments/`-Service (Node + Postgres) nach dem Cloud→Native-Port
- **Entscheidungsfrage:** Braucht das native Gate den separaten payments-Service überhaupt, oder ist die vorhandene integrierte Abrechnung der bessere Weg? Was kann weg, und lohnt sich der Ballast aus vielen Runbooks und doppelter Billing-Logik?

## 1. Entscheidung in einem Satz

**Nein — nicht als separater zweiter Ledger.** Das Gate besitzt bereits User, API-Keys, Wallet, Subscriptions, RPM, Promos, Referrals, Free Tier und die 402-Logik; der payments-Service besitzt nur die Prepaid-/Provider-Schiene, legt dafür aber einen zweiten Postgres-User, eine zweite Order-/Ledger-Welt und eine zweite interne Balance-Autorität an. Wenn Karten-/Prepaid-Top-ups ein Launch-Muss sind, gehört der **Provider-Code in das Gate** (Option B). Wenn nicht, gehören Service und `/credit`-Seite **gestrichen** (Option C). Der Bridge-Bau (Option A) ist die teuerste und langfristig schlechteste Variante. Die vorhandene integrierte Abrechnung ist der richtige **Eigentümer**, aber heute **kein lauffähiger Ersatz**: Sie ist deaktiviert und hat keine Provider-Schiene.

## 2. Der eigentliche Befund: ein PSP ohne Gate-Anbindung

Der Service ist ausdrücklich für einen Gateway-Aufruf gebaut; das native Gate ruft ihn nicht auf. Der Port hat die Service-Grenze kopiert, aber nicht die Gate-Anbindung:

- Das Gate ruft **keinen** der internen Payments-Endpunkte auf. `GATEWAY_API_TOKEN` und `PAYMENTS_API_TOKEN` stehen nur in `deploy/.env.payments.example`; im Gate-Code gibt es keinen Client dafür.
- Der Service bietet `POST /api/payments/internal/usage` und `GET /api/payments/internal/balance` ausdrücklich als „the gateway asks before a request“ an. Das native Gate ist dieser Gateway — fragt aber nicht.
- Der einzige produktive Aufrufer ist die öffentliche Kaufseite: `src/components/BuyCreditForm.tsx` ruft `/api/payments/public/checkout` und `/api/payments/public/orders/:id` auf.
- Diese öffentliche Schiene legt im Payments-Postgres per E-Mail einen **eigenen User** an (`createOrder` in `payments/src/db.mjs`; `ensureUser` ist der separate Usage-Ingest-Pfad) und bucht dort in `credit_ledger`. Das Gate-Konto (SQLite, `users.balance_tokens`) bleibt unberührt.
- Das Gate-Billing ist gleichzeitig hart aus: `configured: false`, `card.enabled: false`, `solana.enabled: false`, `/api/user/billing/topup` und `/api/user/billing/card` antworten mit HTTP 400 „currently disabled“, `subscriptionPayMethods()` liefert `[]`, `quoteSubscription()` wirft „Crypto payments are currently disabled“.

**Ergebnis:** Es gibt heute keinen durchgängigen Geldpfad.

- Mit `WITH_PAYMENTS=1` nimmt `/credit` Geld an, aber das Guthaben landet in einem fremden Postgres-Ledger, nicht im Gate-Wallet.
- Ohne Payments-Overlay ist `/api/payments/*` ein toter Upstream (502), während die Seite im Build weiter existiert.
- Die Seite verspricht „Credit is booked to the account with the email you enter“. Das ist für den Payments-Postgres-User wahr, für das Gate-Konto falsch. `PAYMENTS.md` §6 räumt selbst ein: Zuordnung per E-Mail, **ohne Login**, Kontoinhaberschaft wird nicht bewiesen.

Das ist kein Integrationsdetail. Das ist die Architektur: ein Payments-Service mit eigenem Ledger, der vom Gate nicht benutzt wird, plus eine Kaufseite, die in genau diesem Ledger landet. Der Service ist für einen Gateway-Aufruf gebaut; das native Gate ruft ihn nicht auf. Die Service-Grenze wurde konserviert, die Gate-Anbindung nicht.

## 3. Was genau doppelt ist — und was nicht

Die Formulierung „doppelte Billing-Logik“ ist teilweise richtig, aber unpräzise:

| Bereich | Gate | payments-Service | Doppelung? |
|---|---|---|---|
| User / Konto | SQLite `users` | Postgres `users`, `createOrder` per E-Mail | **Ja**, zweites Konto-Modell |
| API-Keys | Gate-`api_keys` | `api_keys` liegt im Schema, wird vom Prepaid-Pfad aber nicht genutzt | Schema-Rest, kein aktiver Pfad |
| Wallet / Guthaben | `users.balance_tokens`, `balance_transactions`, `wallet.ts` | `users.balance_cents`, `credit_ledger` (append-only, Trigger) | **Ja**, zwei Ledger |
| Order / Checkout | `crypto_payments`, alte deaktivierte Crypto-Endpunkte | `orders` + Stripe/NOWPayments | **Ja**, zwei Order-Welten |
| Spend-Gate | `wallet.ts`, `tokenReservations.ts`, 402 | `/internal/usage`, `/internal/balance` | **Ja**, zwei Balance-Autoritäten (intern ungenutzt) |
| Subscriptions / RPM | vorhanden, aber deaktiviert | **nicht vorhanden** (keine Abos, keine Rechnungen) | Nein — Gate ist alleiniger Eigentümer |
| Promos / Referrals / Free Tier | vorhanden | nicht vorhanden | Nein — Gate ist alleiniger Eigentümer |
| Events | Gate-Webhooks | Svix-Dispatcher + `SVIX_APP_ID` | **Ja**, zweiter Event-Stack |
| Ops | SQLite, Gate-Admin, Gate-Backup (TODO) | Postgres, Adminer, Migrationen, Cron, Metrics, Reaper, Reconciliation, 18 Env-Keys | **Ja**, zweiter Ops-Stack |

Die echte Doppelung ist also **das zweite Prepaid-Wallet samt User-, Order-, Ledger- und internem Balance-Modell**, nicht das Abo-Billing. Der Service hat bewusst keine Subscriptions und keine Rechnungen (`PAYMENTS.md` §6). Wer „doppelte Abrechnung“ sagt, meint vermutlich genau dieses zweite Wallet — und hat im Kern recht.

## 4. Die Optionen

**Nicht weiter verfolgt:** den Payments-Service zum alleinigen Billing-Owner zu machen. Das würde Subscriptions, RPM, Promos, Referrals, Free Tier und 402 in den Postgres-Service portieren — mehr Arbeit als B und gegen die native Richtung (Gate = Fastify/SQLite). Verworfen.

| | A: Service behalten + Bridge bauen | B: Provider in das Gate falten | C: Prepaid streichen | D: Dünner PSP-Adapter (Übergang) |
|---|---|---|---|---|
| Geld-Owner | Payments-Postgres | Gate-SQLite | Gate-SQLite (ohne Top-up) | Gate-SQLite |
| Ledger / User / DB | 2 / 2 / 2 | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 (+ Prozess) |
| Provider-Code | vorhanden | portieren | keiner | vorhanden, aber zustandslos |
| Neue Arbeit | Identity/Claim, Outbox, Reconciliation, FX, Bridge-Tests | Provider-Port, Order-/Ledger-Idempotenz, UI, Währung/Steuer | Löschen, Produktentscheid | Gate-Credit-Endpoint + Adapter, dann löschen |
| Laufender Ballast | hoch: 2 Ledger, 2 User, 18 Env-Keys (davon ~11 Provider-/Checkout-Keys, die ins Gate wandern), Postgres/Ops, 21 Root-MDs | niedrig: 1 Stack | minimal | mittel: Prozess + Adapter bleibt |
| Risiko | dauerhaft hohe Divergenz; Gate-Wallet wird untergeordnet | einmaliger Port; Provider-/Steuer-Edge-Cases | Produktverlust, falls Top-ups gebraucht werden | halber Weg, Prozess bleibt |
| Empfehlung | **nur befristet, nie als Ziel** | **ja, wenn Top-ups Launch-Muss** | **ja, wenn nicht** | **nur Übergang mit Löschdatum** |

**Warum die Optionen so bewertet sind:**

- **A:** Die Bridge ist ein neues verteiltes System (Identity/Claim, Outbox, Reconciliation, FX) zwischen zwei Ledgern; der Payments-Service bleibt mit Postgres/Ops. Nur sinnvoll, wenn Geld sofort fließen muss — befristet, mit Löschdatum.
- **B:** Das Gate bleibt Eigentümer; portiert wird nur die Provider-Schiene (Stripe/NOWPayments, Signaturen, Refund/Dispute, Idempotenz, Rate-Limit). Harte Punkte: Währung/Tax, Idempotenz, Konto-Claim. Der 2-Tage-Spike entscheidet über den Port, nicht die Schätzung.
- **C:** Kleinste Oberfläche; nur nach Null-Saldo-Bestätigung der Bestandsguthaben.
- **D:** Übergang zu B; der separate Prozess bleibt Ballast und ist kein Zielzustand.

## 5. Empfehlung

**B, wenn Karten-/Prepaid-Top-ups ein Launch-Muss sind. C, wenn nicht. A nur als befristete Brücke, D nur als Übergang. Der heutige Zustand (A ohne Brücke) ist keine Option — er ist ein kaputter Geldpfad.**

Die eine Entscheidung, die alles andere bestimmt:

> **Sind Karten-/Prepaid-Top-ups für den Launch erforderlich?**

- **Ja → B.** Provider-Code in das Gate, ein Ledger, `/credit` auf Gate-Endpunkte, Service und Postgres löschen. Realistisch eher 1–3 Wochen technischer Port plus Steuer-/Legal-Klärung — **Schätzung, kein Messwert; der 2-Tage-Spike ist der Gate** —, nicht „9.367 LOC umschreiben“.
- **Nein → C.** Service und Credit-Seiten löschen, Gate-Billing bleibt für später deaktiviert. 1–2 Tage Aufräumen **nur nach Null-Saldo-Bestätigung**; bei echten Salden kommen Export/Claim/Refund dazu. Kein zweiter Stack.
- **„Ja, aber es muss sofort gehen“ → D oder befristete A**, mit Löschdatum und ohne Bridge-Dauerbetrieb.

Die integrierte Abrechnung ist der bessere **Eigentümer**, weil sie die echten Domänenobjekte hat (User, Wallet, Subscriptions, RPM, Promos, Referrals, Free Tier, 402). Sie ist aber kein fertiger Ersatz: `configured:false`, Card/Crypto/Solana aus, `subscriptionPayMethods()` leer. „Einfach das integrierte Billing nehmen“ funktioniert nicht; man muss die Provider-Schiene hineinnehmen oder auf Prepaid verzichten.

## 6. Streichliste (wenn B oder C)

### Sofort streichen / nicht bauen

- **Die Bridge** samt Identity/Claim, Outbox, Reconciliation, `gate_credit_orders`, FX und Bridge-Tests. Nicht bauen.
- **Den ignorierten `apinex-website/`-Checkout** (45 MB, alte Kopie mit eigenem `payments/` und 20 Root-MDs) nach Prüfung der uncommitted Änderungen archivieren oder löschen; er ist nicht in den 9.367 LOC enthalten.
- **Den Payments-Service als Laufzeit**: Server, Postgres-Repo, interne Usage/Balance, Payments-Svix, Metrics, Reaper, Ledger-Check, Boot/Migrate; der Provider-/Reconciliation-Kern (`providers/*`, `signatures`, `money`, `rate-limit`, `reconcile.mjs`, `scripts/provider-reconcile.mjs`) wird vorher portiert.
- **Das zweite Postgres-Schema**: `deploy/db/001_schema.sql` mit `users`, `api_keys`, `orders`, `credit_ledger`; der Prepaid-Pfad braucht es nicht, wenn das Gate den Ledger hat. `api_keys` wird im Service ohnehin nicht genutzt.
- **Die interne zweite Balance-Autorität**: `/api/payments/internal/usage`, `/api/payments/internal/balance`, `ingestUsage`, `GATEWAY_API_TOKEN`; `usage-resilience` und die Gateway-/Usage-Teile aus `flow` entfallen. Das Gate hat `wallet.ts`, `tokenReservations.ts` und 402.
- **Den Payments-Svix-Dispatcher**: `payments/src/webhooks.mjs`, `webhooks`/`svix-config`-Tests; die Gate-Svix-Integration (`server/svix.ts`, `SVIX_API_KEY`/`SVIX_APP_ID`) bleibt.
- **Den zweiten Ops-Stack**: Compose-Overlay, Adminer, Postgres-Backup/Cron, Metrics, Reaper, Ledger-Check, Boot/Migrate; `PAYMENTS_API_TOKEN`, `PAYMENTS_PORT`, `DATABASE_URL`; `DISCORD_OPS_WEBHOOK_URL` entscheiden. Nur DB-/Token-/Port-/Ops-Keys entfallen — Provider-/Checkout-Keys wandern ins Gate, `SVIX_*` bleiben.
- **Den nginx-Sonderweg** `/api/payments/` und den `WITH_PAYMENTS`-Zweig in `deploy.sh`, sobald der Service weg ist. Das Gate braucht stattdessen seinen eigenen Deploy-Schritt (heute TODO in `docs/03-server-cloud.md`).
Die **203 Tests** der Payments-Suite sind kein Portkriterium; portiert wird die Provider-/Reconciliation-Capability, der Rest geht mit dem Service:

| Capability | Aktion | Dateien / Tests / Env |
|---|---|---|
| Provider-Rail (Stripe/NOWPayments, Signaturen, Checkout, Provider-Webhooks, Refund/Dispute) | portieren | `providers/*`, `signatures`, `money`, `rate-limit`, `config.mjs` (Provider-/Checkout-Felder); Provider-/Public-Teile aus `flow`; `signatures`, `deferred-refunds`, `dispute-watch`; `STRIPE_*`, `NOWPAYMENTS_*`, `CHECKOUT_CURRENCY`, `MIN/MAX_AMOUNT_CENTS`, `PUBLIC_BASE_URL` |
| Provider-Reconciliation | portieren | `reconcile.mjs`, `scripts/provider-reconcile.mjs`, `provider-reconcile`; separaten Cron/Wrapper löschen |
| Gate-Svix | behalten | `server/svix.ts`, `SVIX_*`; `payments/src/webhooks.mjs`, `webhooks`/`svix-config`-Tests löschen |
| Interne Usage/Balance | löschen | `ingestUsage`, `/internal/*`, `usage-resilience`, Gateway-/Usage-Teile aus `flow`, Gateway-Felder aus `config.mjs`, `GATEWAY_API_TOKEN` |
| Postgres/User/Ledger | exportieren/claimen/migrieren/erstatten, dann löschen | `db.mjs`, `deploy/db/001_schema.sql`, `DATABASE_URL` |
| Ops (Metrics/Reaper/Ledger-Check/Cron/Boot/Migrate) | löschen | jeweilige Tests; `DISCORD_OPS_WEBHOOK_URL` entscheiden |
| API-Token/Port | löschen | `PAYMENTS_API_TOKEN`, `PAYMENTS_PORT` |
- **Die EUR/USD-Doppelwelt**: eine Währung, eine Steuer-/Rechnungsentscheidung. Kein FX im Ledger.
- **Die irreführende Credit-Copy**, solange nicht ein Ledger der Empfänger ist: „Credit is booked to the account with the email you enter“ ist heute falsch für das Gate-Konto. Die Seite sagt 5–500 €, die Service-Vorlage 10–500 € — auch das ist eine Baustelle.

### Dokumentation

- `PAYMENTS.md` (45,6 KB) → 2–3 Seiten: Provider-Setup, Order-/Ledger-Idempotenz, Refund/Dispute, Secret-Rotation.
- `ZAHLUNGSMITTEL.md` (6,5 KB) und `SVIX-SETUP.md` (5,6 KB) → zusammenführen oder streichen; Svix entfällt mit dem Service.
- Payments-Abschnitte in `BETRIEBSHANDBUCH.md`, `TROUBLESHOOTING.md`, `VPS-*.md` auf den echten Incident-Pfad kürzen.
- Es sind **21 Root-Markdown-Dateien** im Top-Level, nicht 20 Payments-Runbooks. Payments-spezifisch sind v. a. die drei genannten Dateien (~58 KB) plus Abschnitte; viele der übrigen sind VPS-/Deploy-Docs. Die Docs sind ein **Symptom**, nicht die Ursache. Die Ursache ist der zweite Laufzeit-Stack. Wenn der Stack weg ist, schrumpfen die Docs von selbst; übrig bleiben 3–5 Runbooks (Provider-Setup, Refund/Dispute, Secret-Rotation, Incident, ggf. Backup).

## 7. Behalten

- **Gate-Domäne:** `wallet.ts`, `subscriptions.ts`, `subscriptionPayments.ts`, `promo.ts`, `referrals.ts`, Free Tier, 402, Admin-Statistiken, SQLite-Backup.
- **Provider-Kern:** Stripe Checkout + Signatur, NOWPayments Invoice + IPN, Refund/Dispute, Idempotenz, Rate-Limit, Money-Parsing, Order-Status.
- **Provider-Reconciliation:** `reconcile.mjs`, `scripts/provider-reconcile.mjs`, `provider-reconcile`-Test — Geldkorrektheit, nicht Ops.
- **Gate-Svix:** `server/svix.ts`, `SVIX_*` — der eine Event-Stream.
- **Eine** Order-Tabelle mit Unique-Provider-ID, **ein** Ledger (`balance_transactions`/Wallet), **ein** User-/API-Key-Modell, **ein** Event-Stream, **ein** Admin, **ein** Backup.
- **`/credit`-UI**, wenn B: auf Gate-Endpunkte umstellen, an den authentifizierten User binden, Währung/Tax klären.
- **Ein kurzes Runbook** statt 45 KB: Setup, Refund/Dispute, Rotation, Incident.

## 8. Risiken und offene Entscheidungen

**Vor jeder Löschung oder Migration — Bestandsguthaben:** `users`, `orders`, `credit_ledger` aus dem Payments-Postgres exportieren. Zuordnung nur über einen **verifizierten Claim** (eingeloggter Gate-User + Claim-Token oder anderweitig verifizierte E-Mail), niemals über einen stillen E-Mail-Merge. Nur verifizierte Konten migrieren; nicht zuordenbare Salden manuell erstatten/supporten; danach eine **Null-Saldo-Bestätigung** (exportierte Summe = 0 oder vollständig migriert/erstattet) vor jeder Löschung. Ohne echte Zahlungen: explizit bestätigen, dass alle Salden 0 sind. Das ist der größte Produktrisiko-Punkt.

1. **Produkt:** Sind Prepaid-Top-ups Launch-Muss? Ohne diese Antwort ist B vs. C nicht entscheidbar.
2. **Währung/Tax:** USD-Tokens vs. EUR-Kaufseite; Rechnungen/VAT sind im Service bewusst nicht gelöst. Das ist der größte unterschätzte Aufwand bei B.
3. **Konto-Zuordnung:** Die heutige E-Mail-ohne-Login-Zuordnung ist kein tragfähiges Modell für das Gate. B muss an den authentifizierten User binden; ein Claim-Token ist nur eine Übergangslösung.
4. **Idempotenz:** `creditWalletBalance` ignoriert `sourceRef` und schreibt `type='credit'`; Admin/Promo erwarten `top_up`. Der Port muss die Unique-Order-/Provider-Event-Idempotenz aus dem Payments-Service übernehmen, sonst drohen Doppelgutschriften.
5. **Deploy:** Das Gate selbst hat noch keinen `deploy.sh`-Schritt; der Payments-Service hat den vollständigsten optionalen Deploy-Pfad, das Gate keinen. Diese Reihenfolge ist verkehrt. Vor einem Provider-Port braucht das Gate einen eigenen Dienst-/Backup-/Monitoring-Schritt.
6. **Betrieb:** Ein zweiter Ledger ist kein Backup, sondern eine zweite Wahrheit. Zwei Ledger erhöhen die Divergenz-, Reconciliation- und Incident-Last; sie senken sie nicht.
7. **Sicherheit:** Die öffentliche Credit-Seite ohne Login und ohne Ownership-Beweis ist ein Missbrauchs-/Support-Risiko. Sie sollte bis zur Entscheidung nicht als „Guthaben auf dein Konto“ beworben werden.

## 9. Nächster Schritt

0. **Vor B/C — Bestandsguthaben:** Export + verifizierter Claim + Migration nur verifizierter Konten + Refund/Support für nicht zuordenbare Salden + Null-Saldo-Bestätigung. Erst dann löschen. Ohne echte Zahlungen: Null-Saldo explizit bestätigen.
1. **Eine Antwort:** Prepaid-Top-ups Launch-Muss — ja/nein.
2. **Bei Ja:** 2-Tage-Spike „Stripe Checkout + Webhook in das Gate hinter einem Feature-Flag“, inkl. idempotenter Order-Tabelle und Credit-Buchung; danach Port-Entscheidung mit echten Zahlen. Kein Bridge-Bau.
3. **Bei Nein:** 1–2 Tage Löschung von Service, `/credit`, Overlay, Payments-Docs und Payments-Tests — **nur nach Null-Saldo-Bestätigung** (sonst kommen Export/Claim/Refund dazu). Gate-Billing bleibt deaktiviert.
4. **In beiden Fällen:** Dieses ADR als einzige Entscheidungsquelle behalten; den Runbook-Ballast (21 Root-MDs) nicht als Zielzustand akzeptieren.

## 10. Evidenz (Stand 2026-12-02, Working Tree, uncommitted)

- Gate-Billing: `server/routes.ts:1643` `configured:false`; `:1749`/`:1753` Top-up/Card HTTP 400; `server/subscriptionPayments.ts:37` `[]`, `:78` Throw; `src/gate-pages/Billing.tsx:248/268/286` disabled.
- Gate ruft Payments nicht: kein `GATEWAY_API_TOKEN`/`/api/payments/internal` im Gate-Code; nur `src/components/BuyCreditForm.tsx` public checkout.
- Payments: `payments/src/server.mjs` interne Usage-/Balance-Routen; `payments/src/db.mjs` `createOrder`/`credit_ledger`; `ensureUser` nur Usage-Ingest; `deploy/db/001_schema.sql` `users`/`api_keys`/`orders`/`credit_ledger`; `api_keys` in `payments/src`/`scripts` ungenutzt.
- Kaufseite: `src/pages/credit.astro` „5 to 500 €“, `BuyCreditForm` 5–500 €; `PAYMENTS.md` §6 „10–500 €“, „keine Abos, keine Rechnungen“, „E-Mail ohne Login“.
- Umfang: `payments/src` 2.894 LOC, `payments/scripts` 1.595 LOC, `payments/test` 4.878 LOC (22 Testdateien); 18 Env-Keys in `deploy/.env.payments.example` (davon ~11 Provider-/Checkout-Keys, die ins Gate wandern; `SVIX_*` bleiben; nur DB-/Token-/Port-/Ops-Keys entfallen); 21 Root-MDs; `PAYMENTS.md` 45.640 Bytes.
- Deploy: `docker-compose.yml` nur `site`; `deploy/docker-compose.payments.yml` + `docker-compose.db.yml`; `deploy/nginx.conf` `/api/payments/`; `deploy.sh` `WITH_PAYMENTS`; Gate-Deploy TODO in `docs/03-server-cloud.md:40`.

**Inventur-Grenze:** Die Zahlen gelten für den Top-Level-Baum. Der ignorierte `apinex-website/`-Checkout (45 MB, eigenes Git-Repo, 20 Root-MDs, eigenes `payments/`) ist eine zweite alte Kopie und nicht in den 9.367 LOC/21 MDs enthalten. Vor dem Aufräumen `git -C apinex-website status` prüfen, uncommitted Änderungen archivieren; nicht blind löschen.

**Verifikationsgrenze:** Die Geldpfad-Aussagen sind aus Code und Tests abgeleitet (Payments-Suite 203/203, Docs-Drift grün). Eine echte Produktionszahlung mit Gate + Postgres + `/credit` wurde nicht ausgeführt; der Live-Beweis bleibt offen.
