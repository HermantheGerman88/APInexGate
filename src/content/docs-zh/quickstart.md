---
title: 快速上手
description: 创建密钥，向免费模型发送第一次请求，并流式接收回答。
section: 入门
order: 2
updated: '2026-11-24'
---

本指南约两分钟，不需要付款方式。

## 1. 创建密钥

1. 打开[仪表盘](https://apinex.bond/login)，登录或创建账户。
2. 进入 **Keys**，创建密钥并复制。完整密钥只显示一次。

把它存为环境变量，不要写进源码：

```bash
export APINEX_API_KEY="sk-..."
```

## 2. 发送请求

免费分组是验证链路最便宜的方式。本例使用 `free/gemini-3.8-flash`；
[目录](/zh/models?group=free)中的任一 ID 都可以。

```bash
curl https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "free/gemini-3.8-flash",
    "messages": [
      { "role": "system", "content": "You are concise." },
      { "role": "user", "content": "What is a gateway in one sentence?" }
    ]
  }'
```

成功的响应就是熟悉的 OpenAI 格式：

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1764000000,
  "model": "free/gemini-3.8-flash",
  "choices": [
    {
      "index": 0,
      "message": { "role": "assistant", "content": "..." },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 24, "completion_tokens": 31, "total_tokens": 55 }
}
```

## 3. 使用你已有的 SDK

不需要新客户端，只改基础 URL 和密钥。

```ts
import OpenAI from 'openai'

const client = new OpenAI({
  apiKey: process.env.APINEX_API_KEY,
  baseURL: 'https://api.apinex.bond/v1',
})

const completion = await client.chat.completions.create({
  model: 'free/gemini-3.8-flash',
  messages: [{ role: 'user', content: 'Hello' }],
})
```

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["APINEX_API_KEY"],
    base_url="https://api.apinex.bond/v1",
)
```

## 4. 流式接收回答

加上 `"stream": true` 并读取 Server-Sent Events。含中断与用量的完整处理器见
[流式传输](/zh/docs/streaming)。

```bash
curl -N https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"free/gemini-3.8-flash","stream":true,"messages":[{"role":"user","content":"Count to five."}]}'
```

## 5. 选择合适的模型

- 浏览[目录](/zh/models)，按能力、提供方或分组筛选。
- 打开模型页面，获取可直接运行的代码片段与费用估算。
- 把模型 ID 放在配置里，不要在多处硬编码——这才是低成本切换的关键。

## 故障排查

| 现象 | 可能原因 |
| --- | --- |
| `401` | 密钥缺失、被撤销，或用了其他环境的密钥 |
| 模型 `404` | 该模型 ID 对你的账户不可用；检查 `/v1/models` |
| `429` | 速率或配额限制；见[限流](/zh/docs/rate-limits) |
| 空流 | 代理在缓冲响应；对 `text/event-stream` 关闭缓冲 |
