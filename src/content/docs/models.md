---
title: Models and groups
description: How model IDs, the free group, pricing units and capabilities work in the catalog.
section: Getting started
order: 4
updated: '2026-11-24'
---

Every request names a model by its catalog ID, for example `free/gemini-3.8-flash` or
`claude-sonnet-5.5`.

## Groups

The catalog has two billing groups:

| Group | ID pattern | Billing |
| --- | --- | --- |
| Free | `free/...` | No per-token charge; a quota weight applies |
| Metered | plain IDs, e.g. `gpt-6.2-sol` | Input and output priced per 1M tokens |

Some free IDs mirror a metered model. That makes a useful pattern: prototype against
`free/deepseek-v4.1-flash`, then move the same code to `deepseek-v4.1-flash` when you need the
paid lane's guarantees.

## Listing models

```bash
curl https://api.apinex.bond/v1/models \
  -H "Authorization: Bearer $APINEX_API_KEY"
```

The response lists the models your account can use. The public catalog
([/models](/models)) additionally shows prices, context windows and capabilities, and is
generated from the public endpoint `https://apinex.bond/api/public/models`.

## Reading the catalog fields

| Field | Meaning |
| --- | --- |
| `contextWindow` | Maximum context, e.g. `1M` tokens |
| `supportsTools` | The model accepts tool/function definitions |
| `supportsVision` | The model accepts image content parts |
| `dollarsPer1M` / `outputDollarsPer1M` | List price per 1M input/output tokens (USD) |
| `discountDollarsPer1M` | Current promotional price, when published |
| `health` | `live`, `partial` or `unavailable` at the last check |
| `weight` | Free-group quota weight |

Prices are per 1M tokens and exclude taxes. A model with a discount shows both the current and
the list price; the current price is what the account is charged.

## Choosing a model

A practical order:

1. **Start free.** Pick a `free/` model that supports the capabilities you need.
2. **Measure quality.** Run your own evaluation set; public benchmarks rarely match your data.
3. **Compare on price.** The [compare page](/compare) lines up four models side by side.
4. **Check context and latency.** A 1M-token window is wasted on a 2K-token prompt, and a
   reasoning model can be the wrong tool for a classifier.

## Capabilities

Capabilities come from the catalog, not from guesswork. If `supportsTools` is false, the model
does not accept `tools` and will reject tool definitions. Free-group aliases and metered models
can differ here even when the name looks the same.

## Model pages

Each model has a page at `/models/<slug>` with a ready-to-run snippet, a cost calculator, its
context window, capabilities, health and related models. Use the **Copy ID** button to avoid
typos — model IDs are case-sensitive.
