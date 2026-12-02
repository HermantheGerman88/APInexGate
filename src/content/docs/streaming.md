---
title: Streaming
description: Consume server-sent events safely, handle aborts, and reconstruct the final answer.
section: Guides
order: 20
updated: '2026-11-24'
---

Set `"stream": true` and the gateway responds with `text/event-stream`. Each event is a `data:`
line containing a JSON chunk; the stream ends with `data: [DONE]`.

## Raw SSE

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

## Reading it in the browser

`EventSource` cannot send an `Authorization` header, so call the API from your backend, or use
`fetch` with a stream reader:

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

Never assume one network read equals one event: chunks can split mid-line. Buffering on `\n\n`
is what makes this correct.

## Cancelling

Pass an `AbortSignal` to `fetch` and abort on a stop button or timeout. The gateway stops the
upstream request when the client disconnects; tokens already generated are still metered.

## Usage on the last chunk

Depending on the provider, the final chunk includes `usage`. If your billing logic depends on
it, handle a missing `usage` gracefully instead of treating it as zero-cost.

## Proxies

Buffering proxies break streaming. If chunks arrive all at once at the end:

- disable buffering for `text/event-stream` in nginx (`proxy_buffering off`) or Caddy,
- do not compress SSE at the proxy unless it passes data through
  (`proxy_set_header Accept-Encoding ""` is a common fix),
- keep the read timeout above your longest accepted generation.
