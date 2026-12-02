---
title: Migration guide
description: Move from OpenAI or Anthropic to APInex by changing two values, then verify.
section: Guides
order: 24
updated: '2026-11-24'
---

There is no SDK to install. Migration is a configuration change plus a verification pass.

## From OpenAI

```diff
 const client = new OpenAI({
   apiKey: process.env.APINEX_API_KEY,
-  baseURL: 'https://api.openai.com/v1',
+  baseURL: 'https://api.apinex.bond/v1',
 })
```

```diff
-const completion = await client.chat.completions.create({ model: 'gpt-5', ... })
+const completion = await client.chat.completions.create({ model: 'gpt-6.2-sol', ... })
```

Keep the model ID in configuration so you can switch models without a code change.

## From Anthropic

```diff
 const client = new Anthropic({
   apiKey: process.env.APINEX_API_KEY,
-  baseURL: 'https://api.anthropic.com',
+  baseURL: 'https://api.apinex.bond',
 })
```

The Anthropic SDK appends `/v1/messages` itself, so the base URL has no `/v1` suffix. See
[Anthropic Messages](/docs/anthropic-messages).

## From Azure OpenAI or a self-hosted gateway

Any client that accepts a base URL works. If your client requires a deployment name in the path,
keep the path shape your client expects and set the model field to the APInex model ID. Test one
request before migrating traffic.

## Verification checklist

1. **List models** with `GET /v1/models` using the new key. If the model you want is missing, the
   account or plan does not include it.
2. **Send a non-streaming request.** Check `usage` is present.
3. **Send a streaming request** through your real proxy. Confirm chunks arrive incrementally
   rather than all at once.
4. **Exercise tools and vision** if you use them. Capability flags are per model.
5. **Check error handling.** A `401` must not be retried; a `429` must be.
6. **Compare outputs** on a small evaluation set before moving production traffic.

## What changes in behaviour

- **Model names.** Catalog IDs are their own namespace. `free/...` IDs are cheapest and most
  limited.
- **Limits.** Your rate allowance is per account, not per provider contract.
- **Latency.** One extra hop exists. For most applications it is noise; measure it if you are
  latency-bound.
- **Data handling.** The gateway forwards to the upstream provider. Retention depends on that
  provider and the deployment — read the [security page](/security) before regulated workloads.

## Rollback

Because migration is configuration, rollback is too. Keep the previous base URL and key in your
secret store until the new path has run cleanly for a full business cycle.
