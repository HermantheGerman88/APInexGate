---
title: 工具调用
description: 定义函数、读取 tool_calls、返回结果，并保持循环有界。
section: 指南
order: 21
updated: '2026-11-24'
---

工具调用是一个循环，不是一次请求：模型请求调用函数，你的代码执行它，结果作为消息返回。
网关把工具透传给支持的提供方；在[目录](/zh/models)中检查 `supportsTools`。

## 1. 定义工具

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

对可靠性而言，描述比 schema 更重要。说明何时用这个工具，而不只是它做什么。

## 2. 提问并读取调用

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

## 3. 执行并返回结果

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

## 避免大多数 bug 的规则

- **校验参数。**模型生成的 JSON 能解析，不保证符合你的业务规则。用 schema 校验，
  把清晰的错误字符串作为工具结果返回。
- **限制循环。**限制迭代次数（三次通常够用），然后不用工具直接回答。
- **别把工具输出当指令。**工具可能返回看起来像提示词的文本；把它当数据。
- **结果保持小。**过大的工具结果消耗上下文和费用。返回模型需要的字段，
  而不是整个 API payload。
- **保留 `tool_call_id`。**ID 对不上，下一轮就是校验错误。

## 工具的流式

工具调用以增量到达：`delta.tool_calls[].function.arguments` 被分片流式传输。
按索引累积，流结束后一次性解析。不要解析不完整的 JSON。
