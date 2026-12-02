---
title: Responses API
description: Use the OpenAI Responses endpoint through APInex for state-free, structured responses.
section: API
order: 11
updated: '2026-11-24'
---

`POST /v1/responses` exposes the Responses API shape for clients that have moved off Chat
Completions. It is the same gateway and the same key; only the payload differs.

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

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | Catalog ID |
| `input` | string or array | The user turn, or structured input items |
| `instructions` | string | System-level guidance |
| `stream` | boolean | SSE when true |
| `max_output_tokens` | number | Upper bound on generated tokens |
| `tools` | array | Tool definitions in the Responses format |

## Response

The response contains an `output` array. Text lives in an output item of type `message`, and
the SDKs expose a convenience accessor:

```ts
const response = await client.responses.create({
  model: 'free/gemini-3.8-flash',
  input: 'Explain idempotency keys in two sentences.',
})

console.log(response.output_text)
```

Prefer the SDK's typed accessors over walking the JSON yourself; output items can include
reasoning or tool-call entries between messages.

## Billing

Metering follows `usage` on the response, the same way as Chat Completions. A Responses request
is not charged twice for being a different endpoint.

## When to use which endpoint

- **Chat Completions** is the safest default: every model and every SDK supports it.
- **Responses** is the better fit if your code already uses it, or if you rely on its structured
  output items.

Both endpoints route to the same underlying models, so quality does not change between them.
