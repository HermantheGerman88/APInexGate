---
title: 流式传输
description: 安全地消费 Server-Sent Events，处理中断，并重建最终回答。
section: 指南
order: 20
updated: '2026-11-24'
---

设置 `"stream": true`，网关即返回 `text/event-stream`。每个事件是一个 `data:` 行，
内含 JSON 数据块；流以 `data: [DONE]` 结束。

## 原始 SSE

```bash
curl -N https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"free/gemini-3.8-flash","stream":true,"messages":[{"role":"user","content":"Count to five."}]}'
```

```text
data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}

data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"1, "}}]}

data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"2, "}}]}

data: [DONE]
```

## 在浏览器中读取

`EventSource` 发不出 `Authorization` 头；请从后端调 API，或用带流读取器的 `fetch`：

```ts
const response = await fetch('https://api.apinex.bond/v1/chat/completions', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    model: 'free/gemini-3.8-flash',
    stream: true,
    messages: [{ role: 'user', content: 'Count to five.' }],
  }),
})

const reader = response.body!.getReader()
const decoder = new TextDecoder()
let buffer = ''

while (true) {
  const { done, value } = await reader.read()
  if (done) break
  buffer += decoder.decode(value, { stream: true })

  const events = buffer.split('\n\n')
  buffer = events.pop() ?? ''
  for (const event of events) {
    const line = event.split('\n').find((l) => l.startsWith('data: '))
    if (!line) continue
    const payload = line.slice(6)
    if (payload === '[DONE]') return
    const json = JSON.parse(payload)
    process.stdout.write(json.choices?.[0]?.delta?.content ?? '')
  }
}
```

永远不要假设一次网络读取等于一个事件：数据块可能在行中间被切断。按 `\n\n` 做缓冲
才是正确做法。

## 取消

给 `fetch` 传 `AbortSignal`，在停止按钮或超时时 abort。客户端断开后，网关会停止上游
请求；已生成的 token 照样计费。

## 最后一个块中的用量

视提供方而定，最终块包含 `usage`。若计费逻辑依赖它，请优雅处理缺失的 `usage`，
不要当成零费用。

## 代理

缓冲型代理会破坏流式。如果数据块总在最后一次性到达：

- 在 nginx（`proxy_buffering off`）或 Caddy 中对 `text/event-stream` 关闭缓冲；
- 代理侧不对 SSE 压缩，除非它能透传数据
  （`proxy_set_header Accept-Encoding ""` 是常见修复）；
- 读超时保持在你能接受的最长生成时间之上。
