---
title: Anthropic Messages
description: 把 Anthropic SDK 指向 APInex，保持 Messages 的请求与响应格式。
section: API
order: 12
updated: '2026-11-24'
---

`POST /v1/messages` 接受 Anthropic Messages 格式。也就是说，官方 Anthropic SDK 只需改
基础 URL 和密钥即可工作——代码里不需要适配器，也不需要转换层。

## 使用 Anthropic SDK

```ts
import Anthropic from '@anthropic-ai/sdk'

const anthropic = new Anthropic({
  apiKey: process.env.APINEX_API_KEY,
  baseURL: 'https://api.apinex.bond',
})

const message = await anthropic.messages.create({
  model: 'claude-sonnet-5.5',
  max_tokens: 512,
  messages: [{ role: 'user', content: 'Explain the CAP theorem.' }],
})

console.log(message.content)
```

```python
import os
from anthropic import Anthropic

client = Anthropic(
    api_key=os.environ["APINEX_API_KEY"],
    base_url="https://api.apinex.bond",
)
```

注意：Anthropic SDK 的基础 URL 没有 `/v1` 后缀——SDK 会自己追加 `/v1/messages`。

## 请求头

网关在 `x-api-key`（SDK 实际发送的头）和 `Authorization: Bearer` 中都接受你的 APInex
密钥。SDK 的 `anthropic-version` 头保持原样。

## 与 Chat Completions 的请求差异

| Anthropic 字段 | 对应项 |
| --- | --- |
| `system` | 顶层系统提示词（不是一条消息） |
| `messages[].content` | 字符串或内容块（`text`、`image`、`tool_result`） |
| `max_tokens` | Anthropic schema 中必填 |
| `tools` | Anthropic 工具 schema，不是 OpenAI 函数 schema |
| `stop_sequences` | 停止字符串 |

不要混用 schema：发往 `/v1/chat/completions` 的 Anthropic 请求体会校验失败，反之亦然。

## 流式

设置 `stream: true`，消费 Anthropic 风格事件（`message_start`、`content_block_delta`、
`message_stop`）。SDK 的 `stream()` 助手会处理这些事件类型。

## 适用模型

目录中所有模型都可通过该端点调用。它是 Anthropic 模型的当然选择；当你的代码库已经是
Anthropic 形状时，用于其他模型也没问题。
