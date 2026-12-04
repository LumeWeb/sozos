import { useEffect, useState } from 'react'
import type { CloudProvider } from '@sozos/cloud'
import { messageOf } from '@sozos/contracts'
import type { FileResource } from '@sozos/contracts'

/**
 * Finding one file by name, across the whole drive.
 *
 * A search is debounced because a name is typed one letter at a time, capped
 * because more matches than that is a typo, and refused outright when the results
 * disagree with themselves: a drive that returns two files under one id cannot be
 * reviewed.
 */
const SEARCH_LIMIT = 500
const DEBOUNCE_MS = 300

export type SearchResult = {
  /** The name this answer was found for, and the drive that found it. */
  query: string
  provider: CloudProvider | null
  files: FileResource[]
  error?: string
}

export function useFileSearch(
  sourceProvider: CloudProvider | null,
  search: string
): SearchResult | null {
  const [result, setResult] = useState<SearchResult | null>(null)
  const query = search.trim()

  useEffect(() => {
    if (!query || !sourceProvider) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        const files: FileResource[] = []
        const ids = new Set<string>()
        const paths = new Set<string>()
        for await (const file of sourceProvider.searchFiles?.(
          query,
          controller.signal
        ) ?? []) {
          if (controller.signal.aborted) return
          if (
            !file.id ||
            !file.path.startsWith('/') ||
            ids.has(file.id) ||
            paths.has(file.path)
          )
            throw new Error('Drive returned ambiguous search results')
          ids.add(file.id)
          paths.add(file.path)
          files.push(file)
          if (files.length > SEARCH_LIMIT)
            throw new Error(
              `More than ${SEARCH_LIMIT} files matched. Try a more specific name.`
            )
        }
        if (!controller.signal.aborted)
          setResult({ query, provider: sourceProvider, files })
      })().catch((cause) => {
        if (!controller.signal.aborted)
          setResult({
            query,
            provider: sourceProvider,
            files: [],
            error: messageOf(cause)
          })
      })
    }, DEBOUNCE_MS)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [query, sourceProvider])

  // A result belongs to the name it was found for, on the drive that found it: the
  // previous answer stops being the answer the moment either changes, without a
  // render spent clearing it.
  return result && result.query === query && result.provider === sourceProvider
    ? result
    : null
}
