---
title: Errors and retries
description: The error envelope, the status codes that matter, and which failures are safe to retry.
section: Guides
order: 22
updated: '2026-11-24'
---

Errors use the OpenAI envelope, so existing error handling keeps working:

```json
{
  "error": {
    "message": "The model `gpt-9` does not exist or you do not have access to it.",
    "type": "invalid_request_error",
    "code": "model_not_found"
  }
}
```

Read `error.code` for branching and `error.message` for humans. Do not parse the message string.

## Status codes

| Status | Meaning | Retry? |
| --- | --- | --- |
| `400` | Invalid JSON or a field the schema rejects | No — fix the request |
| `401` | Missing, malformed or revoked key | No |
| `403` | Key not permitted for this model or route | No |
| `404` | Unknown path or model ID | No — check `/v1/models` |
| `409` | Conflicting state (rare, e.g. duplicate subscription action) | Usually no |
| `413` | Payload too large | No — shrink images or history |
| `422` | Semantically invalid input | No |
| `429` | Rate or quota limit | Yes — honour `Retry-After` |
| `500` | Gateway error | Yes, with backoff |
| `502` / `504` | Upstream provider failed or timed out | Yes, with backoff |
| `503` | Temporarily unavailable / model offline | Yes, with backoff |

## A retry policy that behaves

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

Guidelines:

- Retry only `429`, `5xx` and network failures.
- Cap total time, not just attempts. A retried request can be slow.
- Add jitter to avoid synchronised retries from many workers.
- Make non-idempotent work idempotent before retrying. A generated answer is not a payment, but
  your downstream write may be.

## Partial streams

A stream can fail after tokens have been produced. Treat the connection end without `[DONE]` as
an incomplete answer: keep what you rendered, mark it incomplete, and do not silently retry into
the same UI element.

## Getting help

Include the model ID, timestamp, HTTP status and `error.code` in a support request. Never send
your API key.
