---
title: Chat Completions
description: OpenAI 兼容的聊天端点——请求字段、响应格式、流式、工具与视觉。
section: API
order: 10
updated: '2026-11-24'
---

`POST /v1/chat/completions` 是主端点。它接受 OpenAI Chat Completions 请求格式，
返回相同的响应对象（含 `usage`）。

## 请求

```json
{
  "model": "free/gemini-3.8-flash",
  "messages": [
    { "role": "system", "content": "Answer in one paragraph." },
    { "role": "user", "content": "What is a token?" }
  ],
  "temperature": 0.7,
  "max_tokens": 512
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `model` | string | 目录 ID，区分大小写 |
| `messages` | array | `system`、`user`、`assistant` 与 `tool` 角色 |
| `stream` | boolean | 发送 Server-Sent Events，而非单个 JSON 体 |
| `temperature` | number | 各提供方范围不同；不确定就别传 |
| `max_tokens` | number | 生成 token 上限 |
| `tools` / `tool_choice` | array / string | 见[工具调用](/zh/docs/tool-calling) |
| `response_format` | object | 模型支持处的 JSON 模式 |

未知字段不算兼容承诺：按 OpenAI schema 定义的来发。

## 响应

```json
{
  "id": "chatcmpl-9f2c",
  "object": "chat.completion",
  "created": 1764000000,
  "model": "free/gemini-3.8-flash",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "A token is the unit models read and bill."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 28,
    "completion_tokens": 18,
    "total_tokens": 46
  }
}
```

`usage` 是计费依据。若上游提供方省略它，网关不会编造数字；把缺失的 `usage`
视为未计费，而非免费。

## 消息内容

`content` 可以是字符串，也可以是内容块数组：

```json
{
  "role": "user",
  "content": [
    { "type": "text", "text": "Describe this chart." },
    { "type": "image_url", "image_url": { "url": "https://example.com/chart.png" } }
  ]
}
```

图片块要求模型具备 `supportsVision`。Base64 data URL 与远程 URL 同样可用，
但计入请求大小限制。

## 流式

设置 `"stream": true` 并加上 `Accept: text/event-stream`。数据块携带
`choices[0].delta.content`；最后一个块含 `finish_reason`，可能含 `usage`。完整处理器见
[流式传输](/zh/docs/streaming)。

## 工具

工具定义使用 OpenAI 函数 schema。模型需要调用函数时会返回 `tool_calls` 而非文本。
往返模式见[工具调用](/zh/docs/tool-calling)。

## 错误

错误使用 OpenAI 错误信封：

```json
{ "error": { "message": "…", "type": "invalid_request_error", "code": "model_not_found" } }
```

状态码与重试策略见[错误](/zh/docs/errors)。
