import type { CloudProvider } from '@sozos/cloud'
import { expect, it, vi } from 'vitest'
import { collectItems } from '@sozos/cloud/testing'
import { account, provider, rawFile } from './__fixtures__/fixes'

it('reports unsupported siblings through the optional callback', async () => {
  const warn = vi.fn()
  const p = provider(async (input, init) =>
    new Request(input, init).url.endsWith('/users/get_current_account')
      ? Response.json(account)
      : Response.json({
          entries: [
            { ...rawFile, is_downloadable: false },
            {
              ...rawFile,
              id: 'id:valid',
              name: 'valid',
              path_display: '/valid',
              path_lower: '/valid'
            }
          ],
          cursor: 'end',
          has_more: false
        })
  )
  const rows = await collectItems(
    (p as CloudProvider).listFolder('root', '', warn)
  )
  expect(rows.map((r) => r.id)).toEqual(['id:valid'])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('non-downloadable'))
})
