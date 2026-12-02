---
title: API 参考
description: 基础 URL、身份验证、端点总览、请求与响应信封、错误码。
section: 运维
order: 31
updated: '2026-11-24'
---

## 基础 URL

```text
https://api.apinex.bond/v1
```

Anthropic SDK 使用不带 `/v1` 后缀的 `https://api.apinex.bond`。

## 身份验证

```http
Authorization: Bearer $APINEX_API_KEY
```

Anthropic 客户端在 `/v1/messages` 上可用 `x-api-key`。密钥在仪表盘的 **Keys** 下创建。

## 端点

| 方法 | 路径 | Body | 返回 |
| --- | --- | --- | --- |
| `POST` | `/chat/completions` | OpenAI Chat Completions | Completion 对象或 SSE 流 |
| `POST` | `/responses` | OpenAI Responses | Response 对象或 SSE 流 |
| `POST` | `/messages` | Anthropic Messages | Message 对象或 SSE 流 |
| `POST` | `/decisions` | 决策载荷 | 决策结果 |
| `GET` | `/models` | — | `{ object: "list", data: [...] }` |
| `GET` | `/balance` | — | 该密钥账户的剩余额度 |
| `GET` | `/subscription` | — | 套餐、配额与重置日期 |
| `GET` | `/rpm` | — | 当前每分钟请求许可 |

## 模型对象

```json
{
  "id": "free/gemini-3.8-flash",
  "object": "model",
  "owned_by": "apinex"
}
```

公开目录补充了本站的商业元数据：

```json
{
  "id": "free/gemini-3.8-flash",
  "name": "Gemini 3.8 Flash",
  "provider": "Free",
  "contextWindow": "1M",
  "weight": 3,
  "supportsTools": true,
  "supportsVision": true,
  "dollarsPer1M": 0,
  "outputDollarsPer1M": 0,
  "health": "live"
}
```

## 聊天补全对象

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 请求标识 |
| `object` | string | `chat.completion` |
| `created` | number | Unix 秒 |
| `model` | string | 回答的模型 |
| `choices[].message` | object | `role`、`content`、可选 `tool_calls` |
| `choices[].finish_reason` | string | `stop`、`length`、`tool_calls`…… |
| `usage.prompt_tokens` | number | 输入 token |
| `usage.completion_tokens` | number | 输出 token |
| `usage.total_tokens` | number | 合计 |

## 错误对象

```json
{
  "error": {
    "message": "Human-readable explanation",
    "type": "invalid_request_error",
    "code": "model_not_found"
  }
}
```

| 代码 | 状态 | 是否重试 |
| --- | --- | --- |
| `invalid_request_error` | 400 / 422 | 否 |
| `authentication_error` | 401 | 否 |
| `permission_error` | 403 | 否 |
| `model_not_found` | 404 | 否 |
| `rate_limit_exceeded` | 429 | 是，等 `Retry-After` |
| `upstream_error` | 502 / 503 | 是，加退避 |

## 流式事件

带 `"stream": true` 的 `POST` 返回 `text/event-stream`。每个 `data:` 行都是与非流式响应
增量形态相同的 JSON 数据块；结束符为 `data: [DONE]`。见[流式传输](/zh/docs/streaming)。

## 版本

除 `/v1` 路径前缀外 API 不分版本。OpenAI 或 Anthropic 形态不会被单方面破坏；
新能力只做加法。产品变更在[更新日志](/zh/changelog)公告。
