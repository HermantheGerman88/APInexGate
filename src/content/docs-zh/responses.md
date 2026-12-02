---
title: Responses API
description: 通过 APInex 使用 OpenAI Responses 端点，获得无状态的结构化响应。
section: API
order: 11
updated: '2026-11-24'
---

`POST /v1/responses` 为已迁移出 Chat Completions 的客户端提供 Responses API 格式。
同一网关、同一密钥；只有 payload 不同。

## 请求

```bash
curl https://api.apinex.bond/v1/responses \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "free/gemini-3.8-flash",
    "instructions": "You are a precise technical writer.",
    "input": "Summarise the difference between SSE and WebSockets."
  }'
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `model` | string | 目录 ID |
| `input` | string 或 array | 用户回合，或结构化输入项 |
| `instructions` | string | 系统级指导 |
| `stream` | boolean | 为 true 时 SSE |
| `max_output_tokens` | number | 生成 token 上限 |
| `tools` | array | Responses 格式的工具定义 |

## 响应

响应包含 `output` 数组。文本位于类型为 `message` 的输出项中，SDK 提供便捷访问器：

```ts
const response = await client.responses.create({
  model: 'free/gemini-3.8-flash',
  input: 'Explain idempotency keys in two sentences.',
})

console.log(response.output_text)
```

优先使用 SDK 的类型化访问器，别自己逐层解析 JSON；消息之间可能夹杂推理或工具调用条目。

## 计费

计费跟随响应中的 `usage`，与 Chat Completions 一样。换个端点的 Responses 请求不会被
收两次费。

## 如何选择

- **Chat Completions** 是最稳妥的默认：所有模型、所有 SDK 都支持。
- **Responses** 更适合代码已在使用它，或依赖其结构化输出项的场景。

两个端点路由到相同的底层模型，质量没有差别。
