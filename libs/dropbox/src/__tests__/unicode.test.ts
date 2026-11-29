import { expect, it } from 'vitest'
import { collectItems } from '@sozos/cloud/testing'
import { DropboxProvider } from '..'

// Independent wire examples: preserve the displayed names, compare canonical paths.
const examples = [
  ['École.txt', '/école.txt'],
  ['ΔΟΚΙΜΗ.txt', '/δοκιμη.txt'],
  ['ПРИМЕР.txt', '/пример.txt']
] as const
function fixture(name: string, canonical: string) {
  const entry = {
    '.tag': 'file',
    id: 'id:unicode',
    name,
    path_display: `/${name}`,
    path_lower: canonical,
    size: 1,
    server_modified: '2020-01-01T00:00:00Z',
    rev: 'unchanged'
  }
  const sibling = (id: string) => ({
    ...entry,
    id: `id:${id}`,
    name: `${id}.txt`,
    path_display: `/${id}.txt`,
    path_lower: `/${id}.txt`
  })
  const paths: string[] = []
  const p = new DropboxProvider({
    clientId: 'test',
    redirectUri: 'https://example.invalid/callback/dropbox',
    fetch: async (input, init) => {
      const r = new Request(input, init)
      expect(r.headers.get('Authorization')).toBe('Bearer controlled')
      if (r.url.endsWith('/users/get_current_account'))
        return Response.json({
          disabled: false,
          account_id: 'dbid:reader',
          root_info: {
            '.tag': 'user',
            home_namespace_id: 'home',
            root_namespace_id: 'home'
          }
        })
      expect(r.headers.get('Dropbox-API-Path-Root')).toBe('{".tag":"home"}')
      const args = (await r.json()) as { path: string }
      if (r.url.endsWith('/files/list_folder')) {
        expect(args.path).toBe('')
        return Response.json({
          entries: [sibling('before'), entry, sibling('after')],
          cursor: 'end',
          has_more: false
        })
      }
      expect(r.url.endsWith('/files/get_metadata')).toBe(true)
      paths.push(args.path)
      expect(['id:unicode', `/${name}`, canonical]).toContain(args.path)
      return Response.json(entry)
    }
  })
  p.restoreSession({
    accessToken: 'controlled',
    scopes: ['files.metadata.read', 'files.content.read', 'account_info.read'],
    expiresAt: 9999999999999
  })
  return { p, paths }
}
for (const [name, canonical] of examples) {
  it(`lists ${name} without hiding siblings before or after it`, async () => {
    const { p } = fixture(name, canonical)
    const rows = await collectItems(p.listFolder('root'))
    expect(rows.map((r) => r.name)).toEqual(['before.txt', name, 'after.txt'])
    expect(rows[1]).toMatchObject({ path: `/${name}`, parentId: 'root' })
  })
  for (const byId of [false, true])
    it(`verifies ${name} HOME roundtrip from ${byId ? 'ID' : 'path selector'} without changing its name`, async () => {
      const { p, paths } = fixture(name, canonical)
      const selector = byId ? 'id:unicode' : `/${name}`
      expect(await p.getMetadata(selector)).toMatchObject({
        id: 'id:unicode',
        name,
        path: `/${name}`,
        parentId: 'root'
      })
      expect(paths).toEqual([selector, canonical])
    })
}
