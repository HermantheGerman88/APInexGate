---
title: Chat Completions
description: Der OpenAI-kompatible Chat-Endpunkt — Request-Felder, Response-Form, Streaming, Tools und Vision.
section: API
order: 10
updated: '2026-11-24'
---

`POST /v1/chat/completions` ist der Hauptendpunkt. Er akzeptiert die OpenAI-Chat-Completions-
Request-Form und gibt dasselbe Response-Objekt inklusive `usage` zurück.

## Request

```json
{
  "model": "free/gemini-3.8-flash",
  "messages": [
    { "role": "system", "content": "Answer in one paragraph." },
    { "role": "user", "content": "What is a token?" }
  ],
  "temperature": 0.7,
  "max_tokens": 512
}
```

| Feld | Typ | Hinweise |
| --- | --- | --- |
| `model` | string | Katalog-ID, case-sensitiv |
| `messages` | array | Rollen `system`, `user`, `assistant` und `tool` |
| `stream` | boolean | Server-Sent Events statt einem JSON-Body senden |
| `temperature` | number | Anbieterabhängiger Bereich; im Zweifel weglassen |
| `max_tokens` | number | Obergrenze für erzeugte Token |
| `tools` / `tool_choice` | array / string | Siehe [Tool-Calling](/de/docs/tool-calling) |
| `response_format` | object | JSON-Modus, wo das Modell ihn unterstützt |

Unbekannte Felder sind kein Kompatibilitätsversprechen: Sende, was das OpenAI-Schema definiert.

## Response

```json
{
  "id": "chatcmpl-9f2c",
  "object": "chat.completion",
  "created": 1764000000,
  "model": "free/gemini-3.8-flash",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "A token is the unit models read and bill."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 28,
    "completion_tokens": 18,
    "total_tokens": 46
  }
}
```

`usage` ist die Basis der Abrechnung. Wenn ein Upstream-Anbieter es weglässt, erfindet das
Gateway keine Zahlen; behandle ein fehlendes `usage` als nicht abgerechnet, nicht als kostenlos.

## Nachrichteninhalt

`content` ist entweder ein String oder ein Array aus Content-Parts:

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "Describe this chart." },
    { "type": "image_url", "image_url": { "url": "https://example.com/chart.png" } }
  ]
}
```

Bild-Parts brauchen `supportsVision` beim Modell. Base64-Data-URLs funktionieren wie
Remote-URLs, zählen aber gegen das Request-Größenlimit.

## Streaming

Setze `"stream": true` und füge `Accept: text/event-stream` hinzu. Chunks tragen
`choices[0].delta.content`; der letzte Chunk hat `finish_reason` und kann `usage` enthalten.
Vollständiger Handler unter [Streaming](/de/docs/streaming).

## Tools

Tool-Definitionen nutzen das OpenAI-Funktionsschema. Das Modell gibt `tool_calls` statt Text
zurück, wenn es ein Funktionsergebnis will. Roundtrip-Muster unter
[Tool-Calling](/de/docs/tool-calling).

## Fehler

Fehler nutzen die OpenAI-Fehlerhülle:

```json
{ "error": { "message": "…", "type": "invalid_request_error", "code": "model_not_found" } }
```

Siehe [Fehler](/de/docs/errors) für Statuscodes und was man erneut versucht.
