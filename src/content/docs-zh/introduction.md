---
title: 介绍
description: APInex 是什么、提供哪些端点，以及网关与 APInexGate、new-api 的关系。
section: 入门
order: 1
updated: '2026-11-24'
---

APInex 是位于多家前沿模型之前的一个 OpenAI 兼容端点。你只需一个密钥和一个基础 URL，
按每次请求选择模型，而不是按合同选择。

```text
https://api.apinex.bond/v1
```

网关是 [APInexGate](https://github.com/Apinex-AI/APInexGate)，一个 MIT 许可的 Fastify
服务。它基于 [new-api](https://github.com/QuantumNous/new-api) 构建——One API 的 AGPL-3.0
分支。两个仓库都是公开的；托管 API 即其受管部署。

## 你能得到什么

- **一种请求格式。**Chat Completions、Responses 与 Anthropic Messages 都讲各自的原生格式，
  现有 SDK 照常工作。
- **真正的目录。**`/v1/models` 列出每个模型的 ID，公开目录还附带每 1M token 价格、
  上下文窗口与能力。
- **免费分组。**以 `free/` 开头的模型 ID 不收 token 费用。
- **按量与订阅计费。**按 token 付费，或购买月度配额。
- **仪表盘而非黑盒。**密钥、用量、余额与 Playground 都和 API 在同一个应用里。

## 端点

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `POST` | `/v1/chat/completions` | OpenAI Chat Completions、流式与工具 |
| `POST` | `/v1/responses` | OpenAI Responses API |
| `POST` | `/v1/messages` | Anthropic Messages API |
| `POST` | `/v1/decisions` | 决策模型（见目录） |
| `GET` | `/v1/models` | 你的密钥可用的模型 |
| `GET` | `/v1/balance` | 剩余额度 |
| `GET` | `/v1/subscription` | 订阅状态与配额 |
| `GET` | `/v1/rpm` | 当前请求速率许可 |

## 下一步

想两分钟跑通一次请求，从[快速上手](/zh/docs/quickstart)开始；如果要先接入已有服务，
先读[身份验证](/zh/docs/authentication)。

> APInex 不会拿你的提示词训练模型。留存取决于上游提供方与部署方式；合同细节见 DPA 与
> [安全页面](/zh/security)。
