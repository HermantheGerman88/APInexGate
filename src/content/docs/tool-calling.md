---
title: Tool calling
description: Define functions, read tool_calls, return results, and keep the loop bounded.
section: Guides
order: 21
updated: '2026-11-24'
---

Tool calling is a loop, not a single request: the model asks for a function call, your code runs
it, and the result goes back as a message. The gateway passes tools through to providers that
support them; check `supportsTools` in the [catalog](/models).

## 1. Define the tools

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

Descriptions matter more than schemas for reliability. Say when to use the tool, not just what
it does.

## 2. Ask, and read the call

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

## 3. Run it and return the result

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

## Rules that prevent most bugs

- **Validate arguments.** The model produces JSON that parses; it does not guarantee your
  business rules. Validate with a schema and return a clear error string as the tool result.
- **Bound the loop.** Cap iterations (three is usually enough), then answer without tools.
- **Do not trust tool output as instructions.** A tool can return text that looks like a prompt;
  treat it as data.
- **Keep results small.** Large tool results eat context and money. Return the fields the model
  needs, not the whole API payload.
- **Preserve `tool_call_id`.** A mismatched ID is a validation error on the next turn.

## Streaming with tools

Tool calls arrive as deltas: `delta.tool_calls[].function.arguments` is streamed in fragments.
Accumulate by index, then parse once the stream finishes. Do not parse partial JSON.
