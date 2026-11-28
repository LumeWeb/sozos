import type { CloudProvider } from '@sozos/cloud'
import { expect, it, vi } from 'vitest'
import { collectItems } from '@sozos/cloud/testing'
import { account, provider, rawFile } from './__fixtures__/fixes'

const folder = {
  '.tag': 'folder',
  id: 'id:folder',
  name: 'Other',
  path_display: '/Other',
  path_lower: '/other'
}

it('rejects a path selector response for another selected folder rather than following it', async () => {
  const p = provider(async (input, init) =>
    new Request(input, init).url.endsWith('/users/get_current_account')
      ? Response.json(account)
      : Response.json(folder)
  )
  await expect(p.describe('/selected')).rejects.toThrow(
    /selector|path.*mismatch/i
  )
})

it('rejects incompatible name/display/lower basenames', async () => {
  const p = provider(async (input, init) =>
    new Request(input, init).url.endsWith('/users/get_current_account')
      ? Response.json(account)
      : Response.json({ ...rawFile, path_lower: '/different.bin' })
  )
  await expect(p.getMetadata('id:file')).rejects.toThrow(/ambiguous|basename/i)
})

for (const path of ['/SAFE.bin', '/名前-SAFE.bin'])
  it(`accepts established ASCII case equivalence and unchanged non-ASCII ${path}`, async () => {
    const name = path.slice(1)
    const p = provider(async (input, init) =>
      new Request(input, init).url.endsWith('/users/get_current_account')
        ? Response.json(account)
        : Response.json({
            ...rawFile,
            name,
            path_display: path,
            path_lower: path.replace(/[A-Z]/g, (c) => c.toLowerCase())
          })
    )
    expect((await p.getMetadata(path)).name).toBe(name)
  })

it('does not guess an unestablished Unicode case-fold mapping', async () => {
  const p = provider(async (input, init) =>
    new Request(input, init).url.endsWith('/users/get_current_account')
      ? Response.json(account)
      : Response.json({
          ...rawFile,
          name: 'İ.bin',
          path_display: '/İ.bin',
          path_lower: '/i.bin'
        })
  )
  await expect(p.getMetadata('id:file')).rejects.toThrow(
    /ambiguous|case|basename/i
  )
})

for (const id of [null, 0, '', 'id:'])
  it(`rejects malformed/nonaddressable metadata identity ${String(id)}`, async () => {
    const p = provider(async (input, init) =>
      new Request(input, init).url.endsWith('/users/get_current_account')
        ? Response.json(account)
        : Response.json({ ...rawFile, id })
    )
    await expect(p.getMetadata('id:file')).rejects.toThrow(/identity/)
  })

it('does not swallow malformed paths just because an entry is unsupported', async () => {
  const warning = vi.fn()
  const p = provider(async (input, init) =>
    new Request(input, init).url.endsWith('/users/get_current_account')
      ? Response.json(account)
      : Response.json({
          entries: [
            { ...rawFile, is_downloadable: false, path_lower: '/different.bin' }
          ],
          has_more: false,
          cursor: 'end'
        })
  )
  await expect(
    collectItems((p as CloudProvider).listFolder('root', '', warning))
  ).rejects.toThrow(/ambiguous/)
  expect(warning).not.toHaveBeenCalled()
})
