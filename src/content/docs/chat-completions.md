---
title: Chat Completions
description: The OpenAI-compatible chat endpoint — request fields, response shape, streaming, tools and vision.
section: API
order: 10
updated: '2026-11-24'
---

`POST /v1/chat/completions` is the main endpoint. It accepts the OpenAI Chat Completions request
shape and returns the same response object, including `usage`.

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

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | Catalog ID, case-sensitive |
| `messages` | array | `system`, `user`, `assistant` and `tool` roles |
| `stream` | boolean | Emit server-sent events instead of one JSON body |
| `temperature` | number | Provider-dependent range; leave unset if unsure |
| `max_tokens` | number | Upper bound on generated tokens |
| `tools` / `tool_choice` | array / string | See [Tool calling](/docs/tool-calling) |
| `response_format` | object | JSON mode where the model supports it |

Unknown fields are not a compatibility promise: send what the OpenAI schema defines.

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

`usage` is what metering uses. If an upstream provider omits it, the gateway does not invent
numbers; treat a missing `usage` as unbilled rather than free.

## Message content

`content` is either a string or an array of content parts:

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "Describe this chart." },
    { "type": "image_url", "image_url": { "url": "https://example.com/chart.png" } }
  ]
}
```

Image parts require `supportsVision` on the model. Base64 data URLs work the same way as remote
URLs, but count against the request size limit.

## Streaming

Set `"stream": true` and add `Accept: text/event-stream`. Chunks carry
`choices[0].delta.content`; the last chunk has `finish_reason` and may include `usage`. Full
handler in [Streaming](/docs/streaming).

## Tools

Tool definitions use the OpenAI function schema. The model returns `tool_calls` instead of text
when it wants a function result. Round-trip pattern in [Tool calling](/docs/tool-calling).

## Errors

Errors use the OpenAI error envelope:

```json
{ "error": { "message": "…", "type": "invalid_request_error", "code": "model_not_found" } }
```

See [Errors](/docs/errors) for the status codes and what to retry.
