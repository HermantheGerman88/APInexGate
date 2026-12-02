---
title: Tool-Calling
description: Funktionen definieren, tool_calls lesen, Ergebnisse zurückgeben und die Schleife begrenzt halten.
section: Anleitungen
order: 21
updated: '2026-11-24'
---

Tool-Calling ist eine Schleife, kein einzelner Request: Das Modell fragt einen Funktionsaufruf an,
dein Code führt ihn aus, und das Ergebnis geht als Message zurück. Das Gateway reicht Tools an
Anbieter durch, die sie unterstützen; prüfe `supportsTools` im [Katalog](/de/models).

## 1. Tools definieren

```ts
const tools = [
  {
    type: 'function' as const,
    function: {
      name: 'get_weather',
      description: 'Current weather for a city',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: 'City name' },
        },
        required: ['city'],
        additionalProperties: false,
      },
    },
  },
]
```

Beschreibungen zählen mehr als Schemas für Zuverlässigkeit. Sag, wann das Tool zu nutzen ist,
nicht nur, was es tut.

## 2. Fragen und den Call lesen

```ts
const first = await client.chat.completions.create({
  model: 'free/gemini-3.8-flash',
  messages: [{ role: 'user', content: 'What is the weather in Berlin?' }],
  tools,
})

const message = first.choices[0].message
const call = message.tool_calls?.[0]
if (!call) {
  console.log(message.content)
  process.exit(0)
}
```

## 3. Ausführen und Ergebnis zurückgeben

```ts
const args = JSON.parse(call.function.arguments) as { city: string }
const result = await getWeather(args.city) // your function

const second = await client.chat.completions.create({
  model: 'free/gemini-3.8-flash',
  messages: [
    { role: 'user', content: 'What is the weather in Berlin?' },
    message,
    {
      role: 'tool',
      tool_call_id: call.id,
      content: JSON.stringify(result),
    },
  ],
  tools,
})

console.log(second.choices[0].message.content)
```

## Regeln, die die meisten Bugs verhindern

- **Argumente validieren.** Das Modell produziert JSON, das parst; deine Geschäftsregeln garantiert
  es nicht. Validiere mit einem Schema und gib einen klaren Fehlerstring als Tool-Ergebnis zurück.
- **Schleife begrenzen.** Iterationen deckeln (drei reichen meist), dann ohne Tools antworten.
- **Tool-Output nicht als Anweisung trauen.** Ein Tool kann Text zurückgeben, der wie ein Prompt
  aussieht; behandle ihn als Daten.
- **Ergebnisse klein halten.** Große Tool-Ergebnisse fressen Kontext und Geld. Gib die Felder
  zurück, die das Modell braucht, nicht den ganzen API-Payload.
- **`tool_call_id` erhalten.** Eine falsche ID ist ein Validierungsfehler im nächsten Turn.

## Streaming mit Tools

Tool-Calls kommen als Deltas: `delta.tool_calls[].function.arguments` wird fragmentiert
gestreamt. Akkumuliere nach Index und parse erst, wenn der Stream fertig ist. Parse niemals
partielles JSON.
