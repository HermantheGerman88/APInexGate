---
title: Quickstart
description: Create a key, send your first request against a free model, and stream the answer.
section: Getting started
order: 2
updated: '2026-11-24'
---

This walkthrough takes about two minutes and needs no payment method.

## 1. Create a key

1. Open the [dashboard](https://apinex.bond/login) and sign in or create an account.
2. Go to **Keys**, create a key and copy it. The full value is shown once.

Store it as an environment variable rather than in source code:

```bash
export APINEX_API_KEY="sk-..."
```

## 2. Send a request

The free group is the cheapest way to check that everything is wired up. This example uses
`free/gemini-3.8-flash`; any ID from [the catalog](/models?group=free) works.

```bash
curl https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "free/gemini-3.8-flash",
    "messages": [
      { "role": "system", "content": "You are concise." },
      { "role": "user", "content": "What is a gateway in one sentence?" }
    ]
  }'
```

A successful response is the familiar OpenAI shape:

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1764000000,
  "model": "free/gemini-3.8-flash",
  "choices": [
    {
      "index": 0,
      "message": { "role": "assistant", "content": "..." },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 24, "completion_tokens": 31, "total_tokens": 55 }
}
```

## 3. Use your existing SDK

You do not need a new client. Change the base URL and the key.

```ts
import OpenAI from 'openai'

const client = new OpenAI({
  apiKey: process.env.APINEX_API_KEY,
  baseURL: 'https://api.apinex.bond/v1',
})

const completion = await client.chat.completions.create({
  model: 'free/gemini-3.8-flash',
  messages: [{ role: 'user', content: 'Hello' }],
})
```

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["APINEX_API_KEY"],
    base_url="https://api.apinex.bond/v1",
)
```

## 4. Stream the answer

Add `"stream": true` and read server-sent events. See [Streaming](/docs/streaming) for a full
handler including aborts and usage.

```bash
curl -N https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"free/gemini-3.8-flash","stream":true,"messages":[{"role":"user","content":"Count to five."}]}'
```

## 5. Pick the right model

- Browse the [catalog](/models) and filter by capability, provider or group.
- Open a model page for a ready-to-run snippet and a cost estimate.
- Keep the model ID in configuration, not hard-coded in several places — that is what makes
  switching cheap.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `401` | Missing or revoked key, or a key from a different environment |
| `404` on a model | The model ID is not available to your account; check `/v1/models` |
| `429` | Rate or quota limit; see [Rate limits](/docs/rate-limits) |
| Empty stream | A proxy is buffering the response; disable buffering for `text/event-stream` |
