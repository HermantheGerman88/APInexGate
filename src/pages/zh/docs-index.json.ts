import type { APIRoute } from 'astro'
import { getCollection } from 'astro:content'

export const GET: APIRoute = async () => {
  const entries = await getCollection('docsZh')
  const index = entries
    .sort((a, b) => a.data.order - b.data.order)
    .map((entry) => ({
      id: entry.id,
      title: entry.data.title,
      description: entry.data.description,
      section: entry.data.section,
      // Strip the loudest Markdown syntax so body matches read naturally.
      body: (entry.body ?? '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#>*`_|-]/g, ' ')
        .replace(/\s+/g, ' ')
        .slice(0, 6000),
    }))

  return new Response(JSON.stringify(index), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}
