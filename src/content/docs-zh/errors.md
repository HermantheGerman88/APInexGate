---
title: 错误与重试
description: 错误信封、关键状态码，以及哪些失败可以安全重试。
section: 指南
order: 22
updated: '2026-11-24'
---

错误使用 OpenAI 信封，现有错误处理照常工作：

```json
{
  "error": {
    "message": "The model `gpt-9` does not exist or you do not have access to it.",
    "type": "invalid_request_error",
    "code": "model_not_found"
  }
}
```

分支看 `error.code`，给人看 `error.message`。不要解析 message 字符串。

## 状态码

| 状态 | 含义 | 是否重试 |
| --- | --- | --- |
| `400` | JSON 非法或字段被 schema 拒绝 | 否——修请求 |
| `401` | 密钥缺失、格式错误或已撤销 | 否 |
| `403` | 密钥对该模型或路由无权限 | 否 |
| `404` | 路径或模型 ID 未知 | 否——检查 `/v1/models` |
| `409` | 状态冲突（少见，如重复的订阅操作） | 一般否 |
| `413` | 载荷过大 | 否——缩小图片或历史 |
| `422` | 语义上非法的输入 | 否 |
| `429` | 速率或配额限制 | 是——遵守 `Retry-After` |
| `500` | 网关错误 | 是，加退避 |
| `502` / `504` | 上游提供方失败或超时 | 是，加退避 |
| `503` | 暂时不可用/模型离线 | 是，加退避 |

## 行为良好的重试策略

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

原则：

- 只重试 `429`、`5xx` 与网络失败。
- 限制总时间，不只限制次数。重试的请求可能很慢。
- 加抖动，避免多 worker 同步重试。
- 重试前让非幂等操作变幂等。生成的回答不是支付，但你的下游写入可能是。

## 不完整的流

流可能在已产生 token 后失败。把没有 `[DONE]` 就结束的连接当作未完成的回答：
保留已渲染的内容，标为不完整，不要静默地在同一 UI 元素里重试。

## 求助

支持请求中附上模型 ID、时间戳、HTTP 状态与 `error.code`。绝不发送你的 API 密钥。
