# Zahlungsmittel — Währung, Gebühren, Anbieter, Coins

Stand: 29.11.2026. Code-Angaben aus `payments/src/config.mjs`,
`payments/src/providers/stripe.mjs`, `payments/src/providers/nowpayments.mjs`.
Externe Gebühren von den Preis-Seiten der Anbieter (unten verlinkt) — vor
jeder Entscheidung dort gegenprüfen, sie ändern sich.

## 1. Währung und Spannen (Code, verifiziert)

| Punkt | Wert | Quelle |
|---|---|---|
| Währung | **EUR** | `CHECKOUT_CURRENCY`, Default `EUR` |
| Mindestbetrag | **10 €** (`MIN_AMOUNT_CENTS`, Vorlage 1000, Code-Fallback 500) | Vorlage + `config.mjs` |
| Höchstbetrag | **500 €** (`MAX_AMOUNT_CENTS`, Default 50000) | `config.mjs` |
| Gateway-Einzelbuchung | max. 10.000 € pro Event | `PAYMENTS.md` §5b |

## 2. Stripe — Karte + PayPal (im Code angebunden, Sichtprüfung verifiziert 30.11.2026)

Was der Code nutzt: gehostete Checkout-Session (`mode: payment`), keine
`payment_method_types` gesetzt — also dynamische Zahlungsmethoden: **Karten
plus Apple/Google Pay** automatisch, **PayPal sobald im Stripe-Dashboard
aktiviert** (kein Code-Eintrag nötig). Stand: PayPal im Dashboard aktiviert, erscheint im Checkout (verifiziert
30.11.2026 per User-Meldung). SEPA-Lastschrift,
SEPA-Überweisung, Klarna sind **nicht** aktiv; sie bräuchten je einen Eintrag
in `createCheckout` plus Tests.

**Empfangen werden:** Kartenzahlungen in EUR auf das Stripe-Guthaben,
Auszahlung auf dein **Bankkonto (IBAN im Stripe-Dashboard)**.

| Zahlungsart | Gebühr (stripe.com/de/pricing) | Bei 10 € |
|---|---|---|
| Standardkarte EWR | **1,5 % + 0,25 €** | 0,40 € |
| Premiumkarte EWR | 2,8 % + 0,25 € | 0,53 € |
| Karte UK | 2,5 % + 0,25 € | 0,50 € |
| Internationale Karte | 3,15 % + 0,25 € | 0,57 € (+ ggf. 2 % FX) |
| PayPal über Stripe (Dashboard) | Stripe **0,2 % + 0,10 €** zzgl. PayPal-Gebühren (PayPal-DE ca. 2,99 % + 0,39 €, **dashboard-pflichtig**) | ca. 0,81 € |
| SEPA-Lastschrift (nicht aktiv) | 0,35 € pauschal | 0,35 € |
| Dispute erhalten (received fee) | **20,00 € je Fall**, auch bei Gewinn **nicht** erstattbar | [Pricing DE](https://stripe.com/de/pricing), [Dispute-Doku](https://docs.stripe.com/disputes/how-disputes-work) |
| Widerspruch einlegen (countered fee) | **20,00 €**, nur bei Gewinn zurück | [Pricing DE](https://stripe.com/de/pricing) |
| Einspruch/Schiedsverfahren | **20,00 €**, auch bei Gewinn nicht zurück | [Pricing DE](https://stripe.com/de/pricing) |
| Auszahlung aufs Bankkonto (Standard, SEPA) | **kostenlos** | — |
| Sofortauszahlung (optional) | 1 %, mind. 0,50 € | — |
| Grundgebühr / Einrichtung | **keine** | — |

Verifiziert 30.11.2026 gegen Stripe-Doku: Unsere gebuchte Zeile ist die **received fee** → Behalten bei `funds_reinstated` ist korrekt, kein Storno nötig, keine Code-/Teständerung. Die countered fee (bei Widerspruch fällig, nur bei Gewinn zurück) buchen wir nicht — sie hat kein Webhook-Signal und bleibt Dashboard-Sache.

Offen: `VPS-ABNAHME.md` Block 3 (10,00 € Echtgeld, danach Refund-Beweis) —
Ergebnis fehlt, daher ist „Stripe funktioniert live" **unbestätigt**.
Verifiziert 30.11.2026: PayPal erscheint im Checkout (User-Meldung) —
damit gilt „PayPal erscheint" als belegt. Offen bleibt der Gebührenabgleich
an der ersten echten Abrechnung (Stripe-Anteil verifiziert, PayPal-Anteil
dashboard-pflichtig).

## 3. NOWPayments — Krypto (im Code angebunden, live-Akzeptanz offen)

Ablauf: Invoice pro Order, **Kunde wählt den Coin** (außer
`NOWPAYMENTS_PAY_CURRENCY` fixiert ihn, z. B. `ltc`), IPN `finished` →
Gutschrift. Nur `finished` zahlt; alles andere wartet.

**Empfangen werden:** alle Coins, die der Kunde schickt — aktuell **300+**
(BTC, ETH, LTC, TRX, XRP, USDT …; Liste: `nowpayments.io/supported-coins`).
Sie landen direkt auf deiner hinterlegten Payout-Wallet (non-custodial,
NOWPayments sieht keinen Private Key). Die Abnahme empfiehlt **LTC/TRX**
(kleinstes Minimum, stabile Gebühr — kein BTC/ETH).

| Punkt | Wert (nowpayments.io/pricing, Helpcenter) |
|---|---|
| Servicegebühr, gleiche Währung rein/raus | **1 %** |
| Servicegebühr mit Tausch/Fixkurs/„Fee zahlt Kunde" | **1,5 %** |
| Netzwerkgebühr (Blockchain, Gas) | je Netz und Last, **extra** |
| Mindestbetrag pro Zahlung | ca. **2–5 $**, je Coin verschieden |
| Höchstbetrag | **keiner** |
| Grundgebühr / Mindestumsatz | **keine** — Konto kostenlos, nur pro Zahlung |
| Konto | E-Mail + Passwort, API-Key, IPN-Secret, eine Payout-Wallet je Coin |

Offen: `VPS-ABNAHME.md` Block 4 (max. 10 € Gegenwert aus echter Wallet,
Minimum live per `/min-amount` geprüft) — Ergebnis fehlt.

## 4. Nicht vorhanden: PayPal, manuelle Überweisung

- **PayPal** ist weder im Code noch im Checkout. Einbau = neuer
  Provider-Adapter (wie `stripe.mjs`), Webhook-Signaturprüfung, Tests, Doku.
  Falls relevant, die Sätze (paypal.com/de/business/paypal-business-fees):
  **2,99 % + 0,39 €** Checkout Inland, Geld-für-Waren 2,49 % + 0,35 €,
  Karten-Chargeback **16 €**, Auszahlung aufs Bankkonto kostenlos.
- **Manuelle Banküberweisung** (Rechnung + Geldeingang prüfen) braucht keinen
  Code: Gutschrift per `admin_adjust_credit` von Hand, Reason
  `manual_adjustment`.
- **Wichtig:** Der Service startet aktuell nur mit **beiden** Providern
  (Stripe- *und* NOWPayments-Keys sind Pflicht, `config.mjs`). „Nur Karte +
  PayPal, kein Krypto" heißt: NOWPayments optional machen **und** PayPal als
  Adapter bauen. Ohne diese Änderung geht kein Krypto-freier Betrieb.

## 5. Unverifizierte Geld-Annahme (ehrlich markiert)

- Die **20-€-Dispute-Fee** ist eine konfigurierte Konstante
  (`STRIPE_DISPUTE_FEE_CENTS`, Default 2000). Stripe schickt sie in **keinem**
  Webhook — pro Disput im Stripe-Dashboard (Dispute-Detail zeigt die Fee)
  gegenprüfen; ändert Stripe den Satz, muss die Variable mit.
- Kartenmix-Annahmen (Standard/Premium/intl) sind Schätzungen, keine Messung.

## 6. Was du für „nur Bankkonto + PayPal" brauchst

1. Bankkonto: IBAN im Stripe-Dashboard hinterlegen — fertig, nichts im Code.
2. PayPal: Business-Account anlegen **und** Adapter einbauen lassen (s. §4).
3. Keine Krypto-Wallet nötig, wenn NOWPayments per Code-Änderung entfällt —
   dann entfällt auch die Wallet-Frage vollständig.

Quellen: `stripe.com/de/pricing`, `stripe.com/de/pricing/local-payment-methods`,
`paypal.com/de/business/paypal-business-fees`, `nowpayments.io/pricing`,
NOWPayments-Helpcenter (Fees, Minimum payment amount), `docs.btcpayserver.org`.
