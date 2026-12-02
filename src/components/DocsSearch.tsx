import { useEffect, useRef, useState } from 'react'
import type { Strings } from '@/i18n/en'
import { en } from '@/i18n/en'

type SearchStrings = Strings['docsSearch']

interface DocHit {
  id: string
  title: string
  description: string
  section: string
  body: string
}

interface Props {
  strings?: SearchStrings
  /** URL of the generated search index JSON. */
  indexUrl?: string
  /** Link prefix for documentation articles. */
  basePath?: string
}

export default function DocsSearch({ strings = en.docsSearch, indexUrl = '/docs-index.json', basePath = '/docs' }: Props) {
  const s = strings
  const [index, setIndex] = useState<DocHit[] | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)

  const load = async () => {
    if (index) return
    try {
      const response = await fetch(indexUrl)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      setIndex((await response.json()) as DocHit[])
    } catch {
      // Cache the miss: the index is a static file that either exists or not.
      setIndex([])
    }
  }

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [])

  const needle = query.trim().toLowerCase()
  // Substring matching alone missed plural queries: "rate limits" did not find
  // the API reference, which says "rate limiting". Fold simple English plurals
  // (limits → limit) and try the folded phrase as well; the exact phrase always
  // wins, so folding only adds recall, never removes it.
  const foldPlural = (token: string) =>
    token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token
  const folded = needle.split(/\s+/).filter(Boolean).map(foldPlural).join(' ')
  const results = !index || needle.length < 2
    ? []
    : index
        .filter((doc) => {
          const haystack = `${doc.title} ${doc.description} ${doc.body}`.toLowerCase()
          return haystack.includes(needle) || haystack.includes(folded)
        })
        .slice(0, 6)

  const go = (id: string) => {
    setOpen(false)
    setQuery('')
    window.location.href = `${basePath}/${id}`
  }

  return (
    <div ref={containerRef} className="relative">
      <label htmlFor="docs-search" className="sr-only">
        {s.label}
      </label>
      <div className="relative">
        <svg
          viewBox="0 0 24 24"
          className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" strokeLinecap="round" />
        </svg>
        <input
          id="docs-search"
          type="search"
          value={query}
          placeholder={s.placeholder}
          autoComplete="off"
          className="input py-2 pl-8 text-[0.82rem]"
          onFocus={() => {
            setOpen(true)
            void load()
          }}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
            setOpen(true)
            void load()
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setActive((current) => Math.min(current + 1, Math.max(results.length - 1, 0)))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActive((current) => Math.max(current - 1, 0))
            } else if (event.key === 'Enter' && results[active]) {
              go(results[active].id)
            } else if (event.key === 'Escape') {
              setOpen(false)
            }
          }}
          role="combobox"
          aria-expanded={open && needle.length >= 2}
          aria-controls="docs-search-results"
          aria-autocomplete="list"
        />
      </div>

      {open && needle.length >= 2 && (
        <ul
          id="docs-search-results"
          className="absolute left-0 right-0 top-full z-40 mt-2 max-h-72 overflow-y-auto rounded-card-sm border border-line-strong bg-surface-2 p-1.5 shadow-float scrollbar-thin"
        >
          {results.length === 0 && (
            <li className="px-2.5 py-2 text-[0.8rem] text-faint">
              {index ? s.noneFound : s.loading}
            </li>
          )}
          {results.map((doc, i) => (
            <li key={doc.id}>
              <a
                href={`${basePath}/${doc.id}`}
                onMouseEnter={() => setActive(i)}
                className={`block rounded-md px-2.5 py-2 text-[0.82rem] ${
                  i === active ? 'bg-brand/10 text-fg' : 'text-muted hover:bg-(--hover)'
                }`}
              >
                <span className="block font-medium">{doc.title}</span>
                <span className="mt-0.5 block text-[0.72rem] text-faint">{doc.section}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
