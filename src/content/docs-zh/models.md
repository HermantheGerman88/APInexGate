---
title: 模型与分组
description: 目录中模型 ID、免费分组、计价单位与能力的工作方式。
section: 入门
order: 4
updated: '2026-11-24'
---

每个请求都用目录 ID 指定模型，例如 `free/gemini-3.8-flash` 或 `claude-sonnet-5.5`。

## 分组

目录有两个计费分组：

| 分组 | ID 模式 | 计费 |
| --- | --- | --- |
| 免费 | `free/...` | 不收 token 费用；适用配额权重 |
| 计量 | 普通 ID，如 `gpt-6.2-sol` | 输入与输出按每 1M token 计价 |

有些免费 ID 镜像了一个付费模型。这形成了一个实用模式：先用
`free/deepseek-v4.1-flash` 做原型，需要付费通道的保障时，再把同样代码切到
`deepseek-v4.1-flash`。

## 列出模型

```bash
curl https://api.apinex.bond/v1/models \
  -H "Authorization: Bearer $APINEX_API_KEY"
```

响应列出你的账户可用的模型。公开目录（[/zh/models](/zh/models)）还展示价格、
上下文窗口与能力，数据来自公开端点 `https://apinex.bond/api/public/models`。

## 读懂目录字段

| 字段 | 含义 |
| --- | --- |
| `contextWindow` | 最大上下文，如 `1M` token |
| `supportsTools` | 模型是否接受工具/函数定义 |
| `supportsVision` | 模型是否接受图片内容块 |
| `dollarsPer1M` / `outputDollarsPer1M` | 每 1M 输入/输出 token 的目录价（美元） |
| `discountDollarsPer1M` | 已发布的当前促销价 |
| `health` | 上次检查为 `live`、`partial` 或 `unavailable` |
| `weight` | 免费分组的配额权重 |

价格按每 1M token 计，不含税。有折扣的模型同时显示现价与目录价；扣费按现价。

## 选择模型

实用顺序：

1. **先用免费。**选一个具备所需能力的 `free/` 模型。
2. **实测质量。**用自己的评测集；公开榜单很少匹配你的数据。
3. **比价格。**[对比页](/zh/compare)可并排比较四个模型。
4. **看上下文与延迟。**2K token 的提示词配 1M token 窗口是浪费；推理模型做分类器
   可能是选错了工具。

## 能力

能力来自目录，不是猜测。`supportsTools` 为 false 时，模型不接受 `tools`，
会拒绝工具定义。免费别名与付费模型的这一项可能不同，即使名字看起来一样。

## 模型页面

每个模型在 `/zh/models/<slug>` 都有专页：可直接运行的代码片段、费用计算器、
上下文窗口、能力、健康状态与相关模型。用 **Copy ID** 按钮避免拼写错误——模型 ID
区分大小写。
