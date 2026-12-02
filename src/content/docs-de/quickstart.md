---
title: Schnellstart
description: Erstelle einen Key, sende deine erste Anfrage an ein kostenloses Modell und streame die Antwort.
section: Erste Schritte
order: 2
updated: '2026-11-24'
---

Dieser Rundgang dauert etwa zwei Minuten und braucht keine Zahlungsmethode.

## 1. Key erstellen

1. Öffne das [Dashboard](https://apinex.bond/login) und melde dich an oder erstelle ein Konto.
2. Gehe zu **Keys**, erstelle einen Key und kopiere ihn. Der volle Wert wird nur einmal gezeigt.

Lege ihn als Umgebungsvariable ab, nicht im Quellcode:

```bash
export APINEX_API_KEY="sk-..."
```

## 2. Anfrage senden

Die kostenlose Gruppe ist der günstigste Weg zu prüfen, ob alles verdrahtet ist. Dieses Beispiel
nutzt `free/gemini-3.8-flash`; jede ID aus [dem Katalog](/de/models?group=free) geht.

```bash
curl https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "free/gemini-3.8-flash",
    "messages": [
      { "role": "system", "content": "You are concise." },
      { "role": "user", "content": "What is a gateway in one sentence?" }
    ]
  }'
```

Eine erfolgreiche Antwort ist die vertraute OpenAI-Form:

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1764000000,
  "model": "free/gemini-3.8-flash",
  "choices": [
    {
      "index": 0,
      "message": { "role": "assistant", "content": "..." },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 24, "completion_tokens": 31, "total_tokens": 55 }
}
```

## 3. Nutze dein bestehendes SDK

Du brauchst keinen neuen Client. Ändere Basis-URL und Key.

```ts
import OpenAI from 'openai'

const client = new OpenAI({
  apiKey: process.env.APINEX_API_KEY,
  baseURL: 'https://api.apinex.bond/v1',
})

const completion = await client.chat.completions.create({
  model: 'free/gemini-3.8-flash',
  messages: [{ role: 'user', content: 'Hello' }],
})
```

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["APINEX_API_KEY"],
    base_url="https://api.apinex.bond/v1",
)
```

## 4. Antwort streamen

Füge `"stream": true` hinzu und lies Server-Sent Events. Einen vollständigen Handler
inklusive Abbrüchen und Usage findest du unter [Streaming](/de/docs/streaming).

```bash
curl -N https://api.apinex.bond/v1/chat/completions \
  -H "Authorization: Bearer $APINEX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"free/gemini-3.8-flash","stream":true,"messages":[{"role":"user","content":"Count to five."}]}'
```

## 5. Das richtige Modell wählen

- Stöbere im [Katalog](/de/models) und filtere nach Capability, Anbieter oder Gruppe.
- Öffne eine Modellseite für ein lauffertiges Snippet und eine Kostenschätzung.
- Halte die Modell-ID in der Konfiguration, nicht hartcodiert an mehreren Stellen — genau das
  macht Wechsel billig.

## Troubleshooting

| Symptom | Wahrscheinliche Ursache |
| --- | --- |
| `401` | Fehlender oder widerrufener Key, oder Key aus einer anderen Umgebung |
| `404` auf ein Modell | Die Modell-ID steht deinem Konto nicht zur Verfügung; prüfe `/v1/models` |
| `429` | Raten- oder Kontingentlimit; siehe [Rate-Limits](/de/docs/rate-limits) |
| Leerer Stream | Ein Proxy puffert die Antwort; Pufferung für `text/event-stream` deaktivieren |
