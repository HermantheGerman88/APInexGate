---
title: Anthropic Messages
description: Zeige mit dem Anthropic-SDK auf APInex und behalte Request- und Response-Form von Messages.
section: API
order: 12
updated: '2026-11-24'
---

`POST /v1/messages` akzeptiert die Anthropic-Messages-Form. Das heißt: Das offizielle
Anthropic-SDK funktioniert nach Ändern von Basis-URL und Key — kein Adapter, keine
Übersetzungsschicht in deinem Code.

## Mit dem Anthropic-SDK

```ts
import Anthropic from '@anthropic-ai/sdk'

const anthropic = new Anthropic({
  apiKey: process.env.APINEX_API_KEY,
  baseURL: 'https://api.apinex.bond',
})

const message = await anthropic.messages.create({
  model: 'claude-sonnet-5.5',
  max_tokens: 512,
  messages: [{ role: 'user', content: 'Explain the CAP theorem.' }],
})

console.log(message.content)
```

```python
import os
from anthropic import Anthropic

client = Anthropic(
    api_key=os.environ["APINEX_API_KEY"],
    base_url="https://api.apinex.bond",
)
```

Beachte: Die Basis-URL hat kein `/v1`-Suffix für das Anthropic-SDK — das SDK hängt
`/v1/messages` selbst an.

## Header

Das Gateway akzeptiert deinen APInex-Key in `x-api-key` (was das SDK sendet) ebenso wie in
`Authorization: Bearer`. Lass den `anthropic-version`-Header des SDKs wie er ist.

## Request-Unterschiede zu Chat Completions

| Anthropic-Feld | Entsprechung |
| --- | --- |
| `system` | System-Prompt auf Top-Ebene (keine Message) |
| `messages[].content` | String oder Content-Blöcke (`text`, `image`, `tool_result`) |
| `max_tokens` | Im Anthropic-Schema Pflicht |
| `tools` | Anthropic-Tool-Schema, nicht das OpenAI-Funktionsschema |
| `stop_sequences` | Stopp-Strings |

Schemas nicht mischen: Ein Anthropic-Request-Body an `/v1/chat/completions` scheitert an der
Validierung, und umgekehrt genauso.

## Streaming

Setze `stream: true` und konsumiere Events im Anthropic-Stil (`message_start`,
`content_block_delta`, `message_stop`). Der `stream()`-Helper des SDKs übernimmt die
Event-Typen für dich.

## Welche Modelle

Jedes Modell im Katalog lässt sich über diesen Endpunkt aufrufen. Für Anthropic-Modelle ist er
die natürliche Wahl; für andere ist er in Ordnung, wenn deine Codebasis ohnehin
Anthropic-förmig ist.
