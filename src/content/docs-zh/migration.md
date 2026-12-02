---
title: 迁移指南
description: 改两个值即可从 OpenAI 或 Anthropic 迁到 APInex，然后验证。
section: 指南
order: 24
updated: '2026-11-24'
---

无需安装 SDK。迁移是一次配置变更加一次验证。

## 从 OpenAI 迁移

```diff
 const client = new OpenAI({
   apiKey: process.env.APINEX_API_KEY,
-  baseURL: 'https://api.openai.com/v1',
+  baseURL: 'https://api.apinex.bond/v1',
 })
```

```diff
-const completion = await client.chat.completions.create({ model: 'gpt-5', ... })
+const completion = await client.chat.completions.create({ model: 'gpt-6.2-sol', ... })
```

把模型 ID 放在配置里，切换模型就不需要改代码。

## 从 Anthropic 迁移

```diff
 const client = new Anthropic({
   apiKey: process.env.APINEX_API_KEY,
-  baseURL: 'https://api.anthropic.com',
+  baseURL: 'https://api.apinex.bond',
 })
```

Anthropic SDK 会自己追加 `/v1/messages`，所以基础 URL 没有 `/v1` 后缀。见
[Anthropic Messages](/zh/docs/anthropic-messages)。

## 从 Azure OpenAI 或自托管网关迁移

任何接受基础 URL 的客户端都可用。如果你的客户端要求路径中有部署名，保持客户端期望的
路径形状，把模型字段设为 APInex 模型 ID。迁移流量前先测试一次请求。

## 验证清单

1. 用新密钥 `GET /v1/models` **列出模型**。想要的模型缺失，说明账户或套餐不包含它。
2. **发送非流式请求**，检查 `usage` 是否存在。
3. 让**流式请求**穿过你的真实代理，确认数据块是增量到达，而非一次全到。
4. 如果你用工具与视觉，**实际演练**它们。能力标志按模型生效。
5. **检查错误处理**：`401` 不得重试；`429` 必须重试。
6. 在小评测集上**对比输出**，再迁移生产流量。

## 行为变化

- **模型名。**目录 ID 是独立命名空间。`free/...` ID 最便宜、限制也最多。
- **限额。**速率许可按账户，不按提供方合同。
- **延迟。**多了一跳。对多数应用这是噪声；延迟敏感请实测。
- **数据处理。**网关转发给上游提供方。留存取决于该提供方与部署——受监管负载先读
  [安全页面](/zh/security)。

## 回滚

因为迁移是配置，回滚也是。把原来的基础 URL 和密钥留在密钥库里，
直到新链路平稳跑满一个完整业务周期。
