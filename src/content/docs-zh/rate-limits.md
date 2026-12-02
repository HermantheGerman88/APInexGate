---
title: 限流与配额
description: 请求速率、免费配额与订阅配额如何相互作用，以及如何查看它们。
section: 指南
order: 23
updated: '2026-11-24'
---

限制有三层：账户的请求速率、套餐的配额，以及上游提供方自身的能力。

## 请求速率

当前许可可用密钥读取：

```bash
curl https://api.apinex.bond/v1/rpm \
  -H "Authorization: Bearer $APINEX_API_KEY"
```

这个数字是该密钥账户此刻的每分钟请求数。把它当提示，而非合同：它会随套餐变化。

超限后，网关返回 `429`。若带有 `Retry-After` 头，就等相应时长再试；否则用带抖动的
指数退避。

## 免费配额

免费分组的请求不花钱，但依然受限。每个免费模型带有配额权重（目录中的 `weight`）。
权重越高，每次请求消耗的免费额度越多。这就是为什么大模型的免费别名比小模型的更
"紧"。

免费额度按仪表盘所示周期重置。它不是生产容量的替代品。

## 订阅配额

订阅是月度配额，以与按量计费相同的单位计量。仪表盘显示当前余额、重置日期与包含的
模型。配额用完后，按套餐设置决定请求停止还是转入余额扣费。

## 并发

并行请求共享同一许可。worker 池开 50 只对批处理任务有意义——前提是速率允许；
否则在客户端排队，把并发限制住。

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

## 429 风暴

如果所有 worker 同时重试，限流永远解不开。三条规则：

1. 在 worker 里退避，不在调用方。
2. 加抖动，并限制总等待。
3. 遇到 `429` 先降并发，再缓慢爬升。

## 提供方限制

即使你的 APInex 额度充足，上游提供方也可能限流某个具体模型。网关对此表现为该模型
的 `429` 或 `503`。切到同能力组的另一个模型是务实的答案；
[目录](/zh/models)让这很容易。
