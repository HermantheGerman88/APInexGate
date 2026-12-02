---
title: API reference
description: Base URL, authentication, endpoint summary, request and response envelopes, and error codes.
section: Operations
order: 31
updated: '2026-11-24'
---

## Base URL

```text
https://api.apinex.bond/v1
```

Anthropic SDKs use `https://api.apinex.bond` without the `/v1` suffix.

## Authentication

```http
Authorization: Bearer $APINEX_API_KEY
```

`x-api-key` is accepted on `/v1/messages` for Anthropic clients. Keys are created in the
dashboard under **Keys**.

## Endpoints

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `POST` | `/chat/completions` | OpenAI Chat Completions | Completion object or SSE stream |
| `POST` | `/responses` | OpenAI Responses | Response object or SSE stream |
| `POST` | `/messages` | Anthropic Messages | Message object or SSE stream |
| `POST` | `/decisions` | Decision payload | Decision result |
| `GET` | `/models` | — | `{ object: "list", data: [...] }` |
| `GET` | `/balance` | — | Remaining credit for the key's account |
| `GET` | `/subscription` | — | Plan, quota and reset date |
| `GET` | `/rpm` | — | Current requests-per-minute allowance |

## Model object

```json
{
  "id": "free/gemini-3.8-flash",
  "object": "model",
  "owned_by": "apinex"
}
```

The public catalog adds the commercial metadata used on this site:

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

## Chat completion object

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Request identifier |
| `object` | string | `chat.completion` |
| `created` | number | Unix seconds |
| `model` | string | Model that answered |
| `choices[].message` | object | `role`, `content`, optional `tool_calls` |
| `choices[].finish_reason` | string | `stop`, `length`, `tool_calls`, … |
| `usage.prompt_tokens` | number | Input tokens |
| `usage.completion_tokens` | number | Output tokens |
| `usage.total_tokens` | number | Sum |

## Error object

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
| `invalid_request_error` | 400 / 422 | No |
| `authentication_error` | 401 | No |
| `permission_error` | 403 | No |
| `model_not_found` | 404 | No |
| `rate_limit_exceeded` | 429 | Yes, after `Retry-After` |
| `upstream_error` | 502 / 503 | Yes, with backoff |

## Streaming events

`POST` with `"stream": true` returns `text/event-stream`. Each `data:` line is a JSON chunk in
the same shape as the non-streaming response's incremental form; the terminator is
`data: [DONE]`. See [Streaming](/docs/streaming).

## Versioning

The API is unversioned beyond the `/v1` path prefix. Breaking changes to the OpenAI or Anthropic
shapes are not made unilaterally; new capabilities are additive. Product changes are announced
on the [changelog](/changelog).
