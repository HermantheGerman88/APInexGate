---
title: API-Referenz
description: Basis-URL, Authentifizierung, Endpunktübersicht, Request- und Response-Hüllen und Fehlercodes.
section: Betrieb
order: 31
updated: '2026-11-24'
---

## Basis-URL

```text
https://api.apinex.bond/v1
```

Anthropic-SDKs nutzen `https://api.apinex.bond` ohne `/v1`-Suffix.

## Authentifizierung

```http
Authorization: Bearer $APINEX_API_KEY
```

`x-api-key` wird auf `/v1/messages` für Anthropic-Clients akzeptiert. Keys werden im Dashboard
unter **Keys** erstellt.

## Endpunkte

| Methode | Pfad | Body | Gibt zurück |
| --- | --- | --- | --- |
| `POST` | `/chat/completions` | OpenAI Chat Completions | Completion-Objekt oder SSE-Stream |
| `POST` | `/responses` | OpenAI Responses | Response-Objekt oder SSE-Stream |
| `POST` | `/messages` | Anthropic Messages | Message-Objekt oder SSE-Stream |
| `POST` | `/decisions` | Decision-Payload | Decision-Ergebnis |
| `GET` | `/models` | — | `{ object: "list", data: [...] }` |
| `GET` | `/balance` | — | Verbleibendes Guthaben für das Konto des Keys |
| `GET` | `/subscription` | — | Plan, Kontingent und Reset-Datum |
| `GET` | `/rpm` | — | Aktuelle Requests-pro-Minute-Erlaubnis |

## Modellobjekt

```json
{
  "id": "free/gemini-3.8-flash",
  "object": "model",
  "owned_by": "apinex"
}
```

Der öffentliche Katalog ergänzt die kommerziellen Metadaten dieser Site:

```json
{
  "id": "free/gemini-3.8-flash",
  "name": "Gemini 3.8 Flash",
  "provider": "Free",
  "contextWindow": "1M",
  "weight": 3,
  "supportsTools": true,
  "supportsVision": true,
  "dollarsPer1M": 0,
  "outputDollarsPer1M": 0,
  "health": "live"
}
```

## Chat-Completion-Objekt

| Feld | Typ | Hinweise |
| --- | --- | --- |
| `id` | string | Request-Kennung |
| `object` | string | `chat.completion` |
| `created` | number | Unix-Sekunden |
| `model` | string | Modell, das geantwortet hat |
| `choices[].message` | object | `role`, `content`, optional `tool_calls` |
| `choices[].finish_reason` | string | `stop`, `length`, `tool_calls`, … |
| `usage.prompt_tokens` | number | Input-Token |
| `usage.completion_tokens` | number | Output-Token |
| `usage.total_tokens` | number | Summe |

## Fehlerobjekt

```json
{
  "error": {
    "message": "Human-readable explanation",
    "type": "invalid_request_error",
    "code": "model_not_found"
  }
}
```

| Code | Status | Retry |
| --- | --- | --- |
| `invalid_request_error` | 400 / 422 | Nein |
| `authentication_error` | 401 | Nein |
| `permission_error` | 403 | Nein |
| `model_not_found` | 404 | Nein |
| `rate_limit_exceeded` | 429 | Ja, nach `Retry-After` |
| `upstream_error` | 502 / 503 | Ja, mit Backoff |

## Streaming-Events

`POST` mit `"stream": true` gibt `text/event-stream` zurück. Jede `data:`-Zeile ist ein JSON-Chunk
in derselben Form wie die inkrementelle Form der nicht-streamenden Response; der Terminator ist
`data: [DONE]`. Siehe [Streaming](/de/docs/streaming).

## Versionierung

Die API ist außer dem `/v1`-Pfadpräfix unversioniert. Breaking Changes an den OpenAI- oder
Anthropic-Formen werden nicht einseitig gemacht; neue Capabilities sind additiv.
Produktänderungen werden im [Changelog](/de/changelog) angekündigt.
