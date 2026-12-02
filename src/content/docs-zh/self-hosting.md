---
title: 自托管
description: 在自己的基础设施上运行 APInexGate——要求、部署形态与运维说明。
section: 运维
order: 30
updated: '2026-11-24'
---

托管 API 是 [APInexGate](https://github.com/Apinex-AI/APInexGate) 的受管部署，
你也可以自己运行。当数据必须留在你的网络内、需要私有模型组合，或在构建白标产品时，
自托管是正确选择。

## APInexGate 是什么

- 带 SQLite 存储的 Fastify 服务。
- OpenAI Chat Completions、Responses、Anthropic Messages 与决策端点。
- 订阅与用量计费，带运营者仪表盘。
- MIT 许可。它基于的上游 `new-api` 项目是 AGPL-3.0，分发修改版之前请同时审查
  两个许可证。

## 要求

| 组件 | 说明 |
| --- | --- |
| Node.js | 当前 LTS；以仓库 `package.json` 为准 |
| SQLite | 放在持久卷上的文件；备份它，别放临时存储 |
| 反向代理 | Caddy、nginx 或 Traefik，负责 TLS 与流式 |
| 上游密钥 | 每个要路由的提供方各一个 |

## 部署形态

1. 克隆仓库，用 lockfile 安装依赖。
2. 复制示例环境文件，填入上游提供方密钥与管理员凭据。变量名以仓库 README 为准。
3. 在反向代理后启动服务，确认 `/v1/models` 有响应。
4. 在运营者仪表盘创建密钥，发送一次测试补全。
5. 把 SQLite 文件放在有备份的卷上，并安排每日拷贝。

```bash
git clone https://github.com/Apinex-AI/APInexGate.git
cd APInexGate
npm ci
cp .env.example .env   # then edit .env
npm run build
npm start
```

命令可能随版本变化——以你要部署的 tag 的 README 为准。

## 穿过代理的流式

流式是常见的自托管故障点。nginx 配置：

```nginx
location /v1/ {
  proxy_pass http://apinexgate:3000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_read_timeout 300s;
}
```

## 运维说明

- **备份。**SQLite 是单个文件：停服后拷贝，或用 SQLite 备份 API。演练恢复。
- **升级。**锁定 tag、读更新日志、备份再部署。会有 schema 变更。
- **密钥。**上游提供方密钥放在服务环境里，绝不进仪表盘的公开设置。
- **可观测性。**保留带状态码与延迟的访问日志；对 5xx 率与上游认证失败告警。
- **容量。**单实例加 SQLite 够一个团队用。水平扩展需要共享数据库与会话方案——
  不要让两个写者同时写一个 SQLite 文件。

## 托管与自托管

| | 托管 API | 自托管 |
| --- | --- | --- |
| 上手 | 两分钟拿到密钥 | 基础设施与升级自己来 |
| 计费 | 按 token 或订阅 | 付你的提供方费用 |
| 数据路径 | 经过 APInex | 留在你的网络 |
| 支持 | 免费含 best-effort，企业版按合同 | 社区与你自己的团队 |

如果想让自托管网关有人代运，那就是我们按项目范围界定的企业部署——见
[企业版](/zh/enterprise)。
