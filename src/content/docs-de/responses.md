---
title: Responses API
description: Nutze den OpenAI-Responses-Endpunkt über APInex für zustandslose, strukturierte Antworten.
section: API
order: 11
updated: '2026-11-24'
---

`POST /v1/responses` stellt die Responses-API-Form für Clients bereit, die von Chat Completions
weg sind. Es ist dasselbe Gateway und derselbe Key; nur der Payload unterscheidet sich.

## Request

```bash
curl https://api.apinex.bond/v1/responses \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "free/gemini-3.8-flash",
    "instructions": "You are a precise technical writer.",
    "input": "Summarise the difference between SSE and WebSockets."
  }'
```

| Feld | Typ | Hinweise |
| --- | --- | --- |
| `model` | string | Katalog-ID |
| `input` | string oder array | Der User-Turn oder strukturierte Input-Items |
| `instructions` | string | Anweisung auf Systemebene |
| `stream` | boolean | SSE bei true |
| `max_output_tokens` | number | Obergrenze für erzeugte Token |
| `tools` | array | Tool-Definitionen im Responses-Format |

## Response

Die Antwort enthält ein `output`-Array. Text steckt in einem Output-Item vom Typ `message`,
und die SDKs bieten einen bequemen Accessor:

```ts
const response = await client.responses.create({
  model: 'free/gemini-3.8-flash',
  input: 'Explain idempotency keys in two sentences.',
})

console.log(response.output_text)
```

Bevorzuge die typisierten SDK-Accessoren gegenüber manuellem JSON-Laufen; Output-Items können
zwischen Messages auch Reasoning- oder Tool-Call-Einträge enthalten.

## Abrechnung

Die Abrechnung folgt `usage` in der Response, genau wie bei Chat Completions. Ein
Responses-Request wird nicht doppelt berechnet, nur weil es ein anderer Endpunkt ist.

## Welcher Endpunkt wann

- **Chat Completions** ist der sicherste Default: Jedes Modell und jedes SDK unterstützt ihn.
- **Responses** passt besser, wenn dein Code ihn ohnehin nutzt oder du auf seine strukturierten
  Output-Items angewiesen bist.

Beide Endpunkte routen auf dieselben Modelle, also ändert sich die Qualität nicht.
