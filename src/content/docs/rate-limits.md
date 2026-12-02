---
title: Rate limits and quotas
description: How request rates, free-tier quotas and subscription quotas interact, and how to read them.
section: Guides
order: 23
updated: '2026-11-24'
---

Limits exist at three layers: the account's request rate, the plan's quota, and the upstream
provider's own capacity.

## Request rate

The current allowance is readable with your key:

```bash
curl https://api.apinex.bond/v1/rpm \
  -H "Authorization: Bearer $APINEX_API_KEY"
```

The number is requests per minute for this key's account at this moment. Treat it as a hint, not
a contract: it can change with your plan.

When you exceed it, the gateway answers `429`. If a `Retry-After` header is present, wait that
long before trying again. Otherwise use exponential backoff with jitter.

## Free-tier quota

Free-group requests cost no money, but they are still limited. Each free model carries a quota
weight (`weight` in the catalog). A higher weight consumes more of the free allowance per
request. That is why a free alias of a large model feels tighter than a free alias of a small
one.

The free allowance resets on a schedule shown in the dashboard. It is not a substitute for
production capacity.

## Subscription quota

A subscription is a monthly quota measured in the same units as pay-as-you-go billing. The
dashboard shows the current balance, the reset date and which models are included. When the
quota is exhausted, the plan setting determines whether requests stop or fall through to credit.

## Concurrency

Parallel requests are limited by the same allowance. A worker pool of 50 is fine for batch jobs
only if the rate allows it; otherwise queue client-side and keep concurrency bounded.

```ts
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = []
  const queue = [...items]
  const workers = Array.from({ length: limit }, async () => {
    while (queue.length) {
      const item = queue.shift()!
      results.push(await fn(item))
    }
  })
  await Promise.all(workers)
  return results
}
```

## 429 storms

If every worker retries at once, the limit never clears. Three rules:

1. Back off in the worker, not in the caller.
2. Add jitter, and cap the total wait.
3. Reduce concurrency after a `429`, then ramp up slowly.

## Provider limits

Even when your APInex allowance is fine, an upstream provider can throttle a specific model.
The gateway surfaces that as `429` or `503` for that model. Falling back to another model in the
same capability class is the practical answer; the [catalog](/models) makes those easy to find.
