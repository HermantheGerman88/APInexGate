---
title: Fehler und Retries
description: Die Fehlerhülle, die Statuscodes, auf die es ankommt, und welche Fehler man sicher erneut versuchen kann.
section: Anleitungen
order: 22
updated: '2026-11-24'
---

Fehler nutzen die OpenAI-Hülle, also funktioniert bestehendes Error-Handling weiter:

```json
{
  "error": {
    "message": "The model `gpt-9` does not exist or you do not have access to it.",
    "type": "invalid_request_error",
    "code": "model_not_found"
  }
}
```

Lies `error.code` für Verzweigungen und `error.message` für Menschen. Parse niemals den
Message-String.

## Statuscodes

| Status | Bedeutung | Retry? |
| --- | --- | --- |
| `400` | Ungültiges JSON oder ein Feld, das das Schema ablehnt | Nein — Request fixen |
| `401` | Fehlender, fehlerhafter oder widerrufener Key | Nein |
| `403` | Key für dieses Modell oder diese Route nicht erlaubt | Nein |
| `404` | Unbekannter Pfad oder unbekannte Modell-ID | Nein — `/v1/models` prüfen |
| `409` | Konfliktierender Zustand (selten, z. B. doppelte Abo-Aktion) | Meist nein |
| `413` | Payload zu groß | Nein — Bilder oder History verkleinern |
| `422` | Semantisch ungültiger Input | Nein |
| `429` | Raten- oder Kontingentlimit | Ja — `Retry-After` beachten |
| `500` | Gateway-Fehler | Ja, mit Backoff |
| `502` / `504` | Upstream-Anbieter schlug fehl oder Timeout | Ja, mit Backoff |
| `503` | Temporär nicht verfügbar / Modell offline | Ja, mit Backoff |

## Eine Retry-Policy, die sich benimmt

```ts
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn()
    } catch (error: any) {
      lastError = error
      const status = error?.status ?? error?.response?.status
      if (status && status < 500 && status !== 429) throw error
      const retryAfter = Number(error?.headers?.['retry-after'])
      const delay = Number.isFinite(retryAfter)
        ? retryAfter * 1000
        : 400 * 2 ** attempt + Math.random() * 250
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  throw lastError
}
```

Richtlinien:

- Nur `429`, `5xx` und Netzwerkfehler erneut versuchen.
- Gesamtzeit deckeln, nicht nur Versuche. Ein wiederholter Request kann langsam sein.
- Jitter einbauen gegen synchronisierte Retries vieler Worker.
- Nicht-idempotente Arbeit vor dem Retry idempotent machen. Eine erzeugte Antwort ist keine
  Zahlung, aber dein Downstream-Write kann eine sein.

## Partielle Streams

Ein Stream kann scheitern, nachdem Token erzeugt wurden. Behandle ein Verbindungsende ohne
`[DONE]` als unvollständige Antwort: Behalte, was gerendert wurde, markiere es als unvollständig
und retrye nicht still in dasselbe UI-Element.

## Hilfe holen

Nenne in einer Support-Anfrage Modell-ID, Timestamp, HTTP-Status und `error.code`. Sende niemals
deinen API-Key.
