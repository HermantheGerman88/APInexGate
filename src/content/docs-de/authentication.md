---
title: Authentifizierung
description: API-Keys erstellen, speichern und rotieren — und erfahren, was ein Key darf.
section: Erste Schritte
order: 3
updated: '2026-11-24'
---

Jeder Request trägt einen API-Key im `Authorization`-Header:

```http
Authorization: Bearer $APINEX_API_KEY
```

Anthropic-Clients senden denselben Key in `x-api-key`; das Gateway akzeptiert beide Header auf
`/v1/messages`.

## Keys erstellen

Keys werden im Dashboard unter **Keys** erstellt. Ein Key wird nur einmal vollständig gezeigt,
bei der Erstellung. Danach ist nur noch ein Präfix sichtbar.

- Benenne einen Key nach dem System, das ihn nutzt (`prod-backend`, `notebook`, `ci-tests`).
- Erstelle separate Keys pro Umgebung. Rotation kostet dann ein Deployment, keinen Ausfall.
- Widerrufe einen Key im selben Screen; der Widerruf greift beim nächsten Request.

## Keys speichern

Halte Keys in einem Secret-Manager oder in den Umgebungsvariablen der Plattform.

```bash
# .env (diese Datei niemals committen)
APINEX_API_KEY=sk-...
```

```ts
const key = process.env.APINEX_API_KEY
if (!key) throw new Error('APINEX_API_KEY is not set')
```

Lege keine Keys in Browser-Code, Mobile-Bundles, öffentliche Repositories oder Analytics. Ein Key
in einem Frontend-Bundle ist ein öffentlicher Key: Jeder kann ihn lesen und dein Guthaben
ausgeben. Leite Browser-Requests über dein eigenes Backend.

## Was ein Key kann

Ein Key authentifiziert Requests und wird dem Konto gutgeschrieben, dem er gehört. Er kann die
Modelle listen, die diesem Konto zur Verfügung stehen, und Guthaben sowie Abo-Status lesen.
Administrative Aktionen — andere Keys erstellen, Pläne ändern, Nutzer verwalten — passieren in
der Dashboard-Session, nicht mit dem API-Key.

## Rotation

1. Erstelle den neuen Key.
2. Rolle ihn im Service aus.
3. Bestätige Traffic auf dem neuen Key im Dashboard.
4. Widerrufe den alten Key.

Überlappende Keys sind in Ordnung; beide werden auf dasselbe Guthaben gebucht.

## Häufige Fehler

| Status | Bedeutung |
| --- | --- |
| `401` | Header fehlt, ist fehlerhaft oder der Key wurde widerrufen |
| `403` | Der Key ist gültig, aber Modell oder Route sind nicht erlaubt |
| `429` | Das Konto hat ein Raten- oder Kontingentlimit erreicht |

Siehe [Fehler](/de/docs/errors) für Response-Form und Retry-Hinweise.
