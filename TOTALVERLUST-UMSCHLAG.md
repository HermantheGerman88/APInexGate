# TOTALVERLUST-UMSCHLAG — Wiederaufbau aus Null

**Zweck:** Alles, was *nicht* in Git steht und für den Neuaufbau nach
`BETRIEBSHANDBUCH.md` §8 nötig ist. Die `BREAK-GLASS.md`-Karte sagt *wie*,
dieser Umschlag liefert *womit* (die Werte, nicht das Verfahren).

> Nur auf Papier, handschriftlich oder als Ausdruck. Ausgefüllt **nie**
> committen, mailen, chatten oder fotografieren. Zwei versiegelte
> Exemplare (Nr. 1 + Nr. 2) an zwei verschiedenen Orten — mehr nicht.

## 1. Inhalt (Checkliste — alles `[EINTRAGEN]`, hier steht kein Secret)

IDs `U1–U11` ↔ Karten-Orte-Liste `BREAK-GLASS.md` §4 (`K1–K11`); Verbrauchsfolge (wann wird was gebraucht) siehe §5.

**Schlüssel (ohne sie ist alles andere wertlos):**
- [ ] **U1** age-Privatschlüssel (eine Zeile, `AGE-SECRET-KEY-…`) — entschlüsselt die Offsite-Backups (↔ Karte K7)
- [ ] **U2** SSH-Privatschlüssel (oder Ort + Passphrase-Hinweis); ggf. Master-Passwort des Passwort-Managers, falls Zugänge dort statt hier liegen (↔ Karte K1)

**Secretsatz des Stacks (Inhalt von `deploy/.env.*`, Stand `[EINTRAGEN: Datum]`):**
- [ ] **U3** Postgres-Passwort / `DATABASE_URL`, `PAYMENTS_API_TOKEN`, `GATEWAY_API_TOKEN`, Stripe-Key + Webhook-Secret, NOWPayments-Key + IPN-Secret (↔ Karte K8)
- [ ] **U4** msmtp-Passwort (`/etc/msmtp/password`), Dead-Man-Ping-URL (`/etc/apinex/ping-url` — notfalls aus healthchecks.io neu kopierbar, trotzdem hier) (↔ Karte K11)

**Zugänge (User + wo 2FA liegt + Wiederherstellungscodes, keine Passwörter im Klartext wenn vermeidbar):**
- [ ] **U5** VPS-Provider (Konsole, Reboot, Reverse-DNS) (↔ Karte K2)
- [ ] **U6** Domain/DNS-Provider (↔ Karte K3)
- [ ] **U7** Stripe-Dashboard, NOWPayments-Dashboard (↔ Karte K4)
- [ ] **U8** healthchecks.io (Dead-Man-Check) (↔ Karte K5)
- [ ] **U9** S3-/Offsite-Storage (`nbg1`: Key-ID + Secret) (↔ Karte K6)
- [ ] **U10** Alarm-Mailbox (Login + App-Passwort, falls nötig) (↔ Karte K9)
- [ ] **U11** Repo-Zugang oder Bundle-Ablage + erwarteter Head `[EINTRAGEN: Hash]` (↔ Karte K10)

**Beilage (ungefaltet, vorne): Deckblatt mit Prüfsummen** (siehe §3) +
Versionszeile: `Umschlag Nr. __, versiegelt am __, Inhaltstand vom __`.

## 2. Lagerung

- **Anforderung:** zwei Gebäude (Brand/Diebstahl treffen nie beide), trocken,
  kein Zugriff für Unbefugte. Vorschläge: Bankschließfach, feuerfester Tresor
  bei einer Vertrauensperson — Entscheidung und Orte hier eintragen:
  Ort Nr. 1 `[EINTRAGEN]`, Ort Nr. 2 `[EINTRAGEN]`.
- **Siegel:** Lasche unterschreiben + Datum quer über Klebung und Umschlag,
  Nummer notieren. Jede Öffnung wird unten protokolliert.
- **Niemals zusammen lagern mit:** Laptop, VPS-Zugangsdaten im Alltag,
  unverschlüsselten USB-Kopien, Fotos des Inhalts.

## 3. Prüfen ohne Verbrennen (Routine, Siegel bleibt zu)

Das Deckblatt trägt **Prüfsummen, keine Secrets**: pro Secret-Datei
`sha256sum`-Wert (auf dem VPS erzeugt, z. B. über die `.env`-Datei und die
Dateien unter `/etc/apinex/` + `/etc/msmtp/password`).

- **Vierteljährlich, 5 Minuten:** Prüfsummen auf dem VPS neu berechnen und
  mit dem Deckblatt vergleichen. Gleich → Umschlag ist aktuell, Siegel
  bleibt zu. Anders → ein Secret wurde rotiert: neuer Umschlag, alter wird
  geschreddert (siehe §4).
- **Öffentliche Gegenprobe ohne Öffnen:** age-**Public**-Key steht im Repo /
  auf dem Deckblatt — Fingerprint vergleichen genügt, um sicher zu sein,
  dass der versiegelte Privat-Schlüssel zum aktuellen Backup-Setup passt.
- **Volle Prüfung nur im Bohrloch:** einmal jährlich (oder nach jedem echten
  Gebrauch) Exemplar Nr. 2 in Ruhe öffnen, einen Wiederherstellungs-Schritt
  trocken durchspielen (z. B. Offsite-Backup testweise entschlüsseln —
  *lesen*, nicht einspielen), danach neu versiegeln, neues Datum, protokollieren.
  Nr. 1 bleibt dabei stets versiegelt — es gibt immer ein ungeöffnetes Exemplar.

## 4. Nach jedem Gebrauch / jeder Rotation

1. Betroffene Blätter ersetzen, Versionszeile + Datum neu, neu versiegeln.
2. Altes Exemplar **schreddern** (Papier) — durchstreichen genügt nicht.
3. Öffnungen und Neuversiegelungen hier protokollieren:

| Datum | Welcher Umschlag | Grund | Neu versiegelt am |
|---|---|---|---|
| | | | |

## 5. Verbrauchsfolge (welches Teil wann gebraucht wird)

Die Reihenfolge steht in `BETRIEBSHANDBUCH.md` §8 — hier nur die
Zuordnung Teil → Schritt. Ein ⚠ hier wäre eine §8-Lücke: Der Fremde
braucht dort einen Folgeauftrag, keine Improvisation.

1. **U5** → §8.1
2. **U2** → §8.1–2
3. **U11** → §8.4
4. **U3** → §8.5
5. **U1 + U9** → §8.7 (nur OFFLINE entschlüsseln — nie auf dem VPS)
6. **U7** → §8.8, §8.13
7. **U6** → §8.9 (erst dort fällig)
8. **U10** → §8.10
9. **U4** → §8.11
10. **U8 + U4** → §8.14 (Dead-Man nach §9)

## Deckblatt-Vorlage (kopieren, ausdrucken, vorne beilegen)

> Ab hier ausschneiden: ein Blatt pro Umschlag-Exemplar. Handschriftlich
> füllen, Prüfsummen auf dem VPS erzeugen (`sha256sum <Datei>`), nie Secrets
> aufs Deckblatt — nur Hashes und Fingerprints.

```
TOTALVERLUST-UMSCHLAG  Nr.: ____   versiegelt am: __________
Inhaltstand vom: __________          nächste Prüfung: __________
age-Public-Key-Fingerprint: ______________________________________
```

**Inventar (alles drin? abhaken):**

- [ ] age-Privatschlüssel (1 Zeile) (U1)
- [ ] SSH-Key / Key-Ablage + Passphrase-Hinweis (U2)
- [ ] `deploy/.env.*`-Secretsatz (Stand siehe Datum oben) (U3)
- [ ] msmtp-Passwort, Dead-Man-Ping-URL (U4)
- [ ] VPS-Provider-Login, DNS-Login (U5, U6)
- [ ] Provider-Dashboards + Keys (Stripe, NOWPayments) (U7)
- [ ] healthchecks.io-Login, S3-`nbg1`-Zugang (U8, U9)
- [ ] Alarm-Mailbox-Zugang, Repo-/Bundle-Ort + Head-Hash (U10, U11)

**Prüfsummen (siegelfreie Prüfung nach §3):**

| Datei auf dem VPS | sha256 (hier eintragen) | geprüft am |
|---|---|---|
| `deploy/.env.db` | | |
| `deploy/.env.payments` | | |
| `deploy/.env.offsite` | | |
| `/etc/apinex/ping-url` | | |
| `/etc/msmtp/password` | | |

Unterschrift + Datum: ______________________________
