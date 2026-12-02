import { defineCollection, z } from 'astro:content'
import { glob } from 'astro/loaders'

const docsSchema = z.object({
  title: z.string(),
  description: z.string(),
  section: z.string(),
  order: z.number(),
  updated: z.string().optional(),
})

const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs' }),
  schema: docsSchema,
})

// German and Chinese article translations. Same file names and `order` as the
// English originals, so /de/docs/<id> and /zh/docs/<id> mirror /docs/<id>.
const docsDe = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs-de' }),
  schema: docsSchema,
})

const docsZh = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs-zh' }),
  schema: docsSchema,
})

const legalSchema = z.object({
  title: z.string(),
  description: z.string(),
  updated: z.string(),
})

const legal = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/legal' }),
  schema: legalSchema,
})

// Translated legal placeholders. They stay noindex until counsel finalises
// the texts, same as the English originals.
const legalDe = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/legal-de' }),
  schema: legalSchema,
})

const legalZh = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/legal-zh' }),
  schema: legalSchema,
})

export const collections = { docs, docsDe, docsZh, legal, legalDe, legalZh }
