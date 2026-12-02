---
title: Introduction
description: What APInex is, which endpoints it exposes, and how the gateway relates to APInexGate and new-api.
section: Getting started
order: 1
updated: '2026-11-24'
---

APInex is a single, OpenAI-compatible endpoint in front of frontier models from several
providers. You hold one key and one base URL, and you choose the model per request — not per
contract.

```text
https://api.apinex.bond/v1
```

The gateway is [APInexGate](https://github.com/Apinex-AI/APInexGate), an MIT-licensed Fastify
service. It builds on [new-api](https://github.com/QuantumNous/new-api), the AGPL-3.0 fork of
One API. Both repositories are public; the hosted API is the managed deployment.

## What you get

- **One request shape.** Chat Completions, Responses and Anthropic Messages all speak their
  native formats, so existing SDKs keep working.
- **A real catalog.** `/v1/models` lists every model with its ID, and the public catalog adds
  prices per 1M tokens, context windows and capabilities.
- **A free group.** Model IDs that start with `free/` have no per-token price.
- **Metered and subscription billing.** Pay per token, or buy a monthly quota.
- **A dashboard, not a black box.** Keys, usage, balance and playground live in the same
  application as the API.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/v1/chat/completions` | OpenAI Chat Completions, streaming and tools |
| `POST` | `/v1/responses` | OpenAI Responses API |
| `POST` | `/v1/messages` | Anthropic Messages API |
| `POST` | `/v1/decisions` | Decision models (see the catalog for which) |
| `GET` | `/v1/models` | Models your key can use |
| `GET` | `/v1/balance` | Remaining credit |
| `GET` | `/v1/subscription` | Subscription state and quota |
| `GET` | `/v1/rpm` | Current request-rate allowance |

## Where to go next

Start with the [quickstart](/docs/quickstart) if you want a request running in two minutes, or
read [authentication](/docs/authentication) first if you are wiring this into an existing
service.

> APInex does not train on your prompts. Retention depends on the upstream provider and the
> deployment; the contractual details are in the DPA and on the [security page](/security).
