---
title: Anthropic Messages
description: Point the Anthropic SDK at APInex and keep the Messages request and response shapes.
section: API
order: 12
updated: '2026-11-24'
---

`POST /v1/messages` accepts the Anthropic Messages shape. That means the official Anthropic SDK
works after changing the base URL and the key — no adapter, no translation layer in your code.

## With the Anthropic SDK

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

Note the base URL has no `/v1` suffix for the Anthropic SDK: the SDK appends `/v1/messages`
itself.

## Headers

The gateway accepts your APInex key in `x-api-key` (what the SDK sends) as well as
`Authorization: Bearer`. Keep the SDK's `anthropic-version` header as it is.

## Request differences from Chat Completions

| Anthropic field | Equivalent |
| --- | --- |
| `system` | Top-level system prompt (not a message) |
| `messages[].content` | String or content blocks (`text`, `image`, `tool_result`) |
| `max_tokens` | Required in the Anthropic schema |
| `tools` | Anthropic tool schema, not the OpenAI function schema |
| `stop_sequences` | Stop strings |

Do not mix schemas: an Anthropic request body sent to `/v1/chat/completions` fails validation,
and the reverse is also true.

## Streaming

Set `stream: true` and consume Anthropic-style events (`message_start`, `content_block_delta`,
`message_stop`). The SDK's `stream()` helper handles the event types for you.

## Which models

Any model in the catalog can be called through this endpoint. It is the natural choice for
Anthropic models, and it is fine for others when your codebase is already Anthropic-shaped.
