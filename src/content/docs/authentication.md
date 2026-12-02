---
title: Authentication
description: Create, store and rotate API keys, and learn what a key is allowed to do.
section: Getting started
order: 3
updated: '2026-11-24'
---

Every request carries an API key in the `Authorization` header:

```http
Authorization: Bearer $APINEX_API_KEY
```

Anthropic clients send the same key in `x-api-key`; the gateway accepts both headers on
`/v1/messages`.

## Creating keys

Keys are created in the dashboard under **Keys**. A key is shown in full once, at creation.
Afterwards only a prefix is visible.

- Name a key after the system that uses it (`prod-backend`, `notebook`, `ci-tests`).
- Create separate keys per environment. Rotation then costs one deployment, not an outage.
- Revoke a key in the same screen; revocation takes effect on the next request.

## Storing keys

Keep keys in a secret manager or the platform's environment variables.

```bash
# .env (never commit this file)
APINEX_API_KEY=sk-...
```

```ts
const key = process.env.APINEX_API_KEY
if (!key) throw new Error('APINEX_API_KEY is not set')
```

Do not put keys in browser code, mobile bundles, public repositories or analytics. A key in a
frontend bundle is a public key: anyone can read it and spend your balance. Route browser
requests through your own backend.

## What a key can do

A key authenticates requests and is metered against the account that owns it. It can list the
models available to that account and read balance and subscription state. Administrative actions
— creating other keys, changing plans, managing users — happen in the dashboard session, not
with the API key.

## Rotation

1. Create the new key.
2. Deploy it to the service.
3. Confirm traffic on the new key in the dashboard.
4. Revoke the old key.

Overlapping keys are fine; both are metered to the same balance.

## Common errors

| Status | Meaning |
| --- | --- |
| `401` | Header missing, malformed, or the key was revoked |
| `403` | The key is valid but the model or route is not permitted |
| `429` | The account hit a rate or quota limit |

See [Errors](/docs/errors) for the response body shape and retry guidance.
