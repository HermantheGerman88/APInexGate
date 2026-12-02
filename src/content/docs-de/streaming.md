---
title: Streaming
description: Server-Sent Events sicher konsumieren, Abbrüche behandeln und die finale Antwort rekonstruieren.
section: Anleitungen
order: 20
updated: '2026-11-24'
---

Setze `"stream": true`, und das Gateway antwortet mit `text/event-stream`. Jedes Event ist eine
`data:`-Zeile mit einem JSON-Chunk; der Stream endet mit `data: [DONE]`.

## Rohes SSE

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

## Im Browser lesen

`EventSource` kann keinen `Authorization`-Header senden; rufe die API also von deinem Backend
auf oder nutze `fetch` mit Stream-Reader:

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

Nimm nie an, dass ein Netzwerk-Read einem Event entspricht: Chunks können mitten in der Zeile
splitten. Puffern auf `\\n\\n` ist das, was das korrekt macht.

## Abbrechen

Übergib ein `AbortSignal` an `fetch` und brich bei Stopp-Button oder Timeout ab. Das Gateway
stoppt den Upstream-Request, wenn der Client trennt; bereits erzeugte Token werden trotzdem
abgerechnet.

## Usage im letzten Chunk

Je nach Anbieter enthält der finale Chunk `usage`. Wenn deine Abrechnungslogik darauf aufbaut,
behandle ein fehlendes `usage` sauber, statt es als Nullkosten zu werten.

## Proxys

Puffernde Proxys brechen Streaming. Wenn Chunks alle auf einmal am Ende ankommen:

- Pufferung für `text/event-stream` in nginx (`proxy_buffering off`) oder Caddy deaktivieren,
- am Proxy nicht komprimieren, außer er reicht Daten durch
  (`proxy_set_header Accept-Encoding ""` hilft oft),
- den Read-Timeout über deiner längsten akzeptierten Generierung halten.
