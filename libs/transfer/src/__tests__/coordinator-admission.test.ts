import { expect, it, vi } from 'vitest'
import { DropboxProvider } from '@sozos/dropbox'
import { TransferCoordinator, type JobLease } from '@sozos/transfer'
import { createTransferStorage, readStoredCheckpoint } from '@sozos/persist'
import { NOT_COMMITTED, OUTCOME } from '@sozos/contracts'
import type { FileWriter } from '@sozos/contracts'
const approved = [
  'files.metadata.read',
  'files.content.read',
  'account_info.read'
]
async function fixture(root = 'root') {
  const state = {
    account: 'dbid:reader',
    home: 'home-ns',
    accountStatus: 200,
    path: '/Photos/empty.bin',
    parent: 'id:photos',
    parentName: 'Photos',
    revision: 'RAW-revision'
  }
  const downloads = vi.fn()
  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const r = new Request(input, init)
      expect(r.headers.get('Authorization')).toBe(
        'Bearer private-control-token'
      )
      if (r.url.endsWith('/users/get_current_account')) {
        expect(r.headers.get('Dropbox-API-Path-Root')).toBeNull()
        return Response.json(
          {
            disabled: false,
            account_id: state.account,
            root_info: {
              '.tag': 'team',
              home_namespace_id: state.home,
              root_namespace_id: 'not-authorized-team-root'
            }
          },
          { status: state.accountStatus }
        )
      }
      expect(r.headers.get('Dropbox-API-Path-Root')).toBe('{".tag":"home"}')
      if (r.url.endsWith('/files/download')) {
        downloads()
        expect(new URL(r.url).search).toBe('')
        return new Response(new Uint8Array())
      }
      const args = (await r.json()) as {
        path: string
      }
      const photo = {
        '.tag': 'folder',
        id: state.parent,
        name: state.parentName,
        path_display: `/${state.parentName}`,
        path_lower: `/${state.parentName.toLowerCase()}`
      }
      const selected = {
        '.tag': 'folder',
        id: 'id:photos',
        name: 'Photos',
        path_display: '/Photos',
        path_lower: '/photos'
      }
      const file = {
        '.tag': 'file',
        id: 'id:file',
        name: 'empty.bin',
        path_display: state.path,
        path_lower: state.path.toLowerCase(),
        size: 0,
        server_modified: '2020-01-01T00:00:00Z',
        client_modified: '2020-01-01T00:00:00Z',
        rev: state.revision
      }
      if (r.url.endsWith('/files/list_folder'))
        return Response.json({
          entries: [file],
          has_more: false,
          cursor: 'end'
        })
      // The one entry this path or id names, or nothing for a path the listing lacks.
      const entry = [file, selected, photo].find(
        (candidate) =>
          args.path === candidate.id || args.path === candidate.path_lower
      )
      return entry ? Response.json(entry) : Response.json({}, { status: 409 })
    }
  )
  const connect = (scopes = approved) => {
    const p = new DropboxProvider({
      clientId: 'synthetic',
      redirectUri: 'https://example.invalid/callback/dropbox',
      fetch
    })
    p.restoreSession({
      accessToken: 'private-control-token',
      scopes,
      expiresAt: 9999999999999
    })
    return p
  }
  const source = connect()
  const target = {
    getAppMeta: () => ({ name: 'generic' }),
    describe: async () => ({
      adapter: 'generic',
      deployment: 'https://target.invalid',
      principal: 'writer',
      namespace: 'app',
      root: 'objects'
    }),
    writeFile: vi.fn(async (path, stream) => {
      expect((await new Response(stream).arrayBuffer()).byteLength).toBe(0)
      return { success: true, path }
    })
  } as unknown as FileWriter
  const storage = await createTransferStorage('test')
  const held = new Set<string>()
  const lease: JobLease = {
    async withExclusive(id, body) {
      if (held.has(id)) throw new Error('busy')
      held.add(id)
      try {
        return await body({
          lost: new AbortController().signal,
          assertHeld() {
            if (!held.has(id)) throw new Error('lost')
          }
        })
      } finally {
        held.delete(id)
      }
    }
  }
  const engine = new TransferCoordinator(storage, lease)
  const entries = []
  for await (const entry of source.listFolder(
    'id:photos',
    root === 'root' ? 'Photos' : ''
  ))
    if ('size' in entry) entries.push(entry)
  const plan = await engine.prepareBytes(
    source,
    target,
    entries,
    root,
    async (file, now) => ({
      name: file.name,
      type: 'application/octet-stream',
      size: file.size,
      directory: file.path.slice(0, file.path.lastIndexOf('/')),
      createdAt: file.modifiedTime ?? now,
      updatedAt: file.modifiedTime ?? now,
      typeBasis: 'unknown',
      timeBasis: file.modifiedTime === null ? 'import-time' : 'source'
    })
  )
  return {
    state,
    source,
    connect,
    target,
    storage,
    lease,
    engine,
    plan,
    downloads
  }
}
for (const root of ['root', 'id:photos'])
  it(`executes a verified HOME Dropbox job with optional checksum/zero-byte generic support, root=${root}`, async () => {
    const f = await fixture(root)
    expect(f.plan.items[0]!.selection.file).toMatchObject({
      parentId: 'id:photos',
      revision: 'RAW-revision',
      path: root === 'root' ? '/Photos/empty.bin' : '/empty.bin'
    })
    expect(f.plan.items[0]!.selection.file.checksums).toBeUndefined()
    expect(
      (await f.engine.executeBytes(f.plan, f.source, f.target))[0]!.success
    ).toBe(true)
    expect(f.engine.getSnapshot()!.status).toBe('completed')
    expect(f.downloads).toHaveBeenCalledTimes(1)
    const saved = await readStoredCheckpoint(f.storage, f.plan.id)
    expect(saved!.plan.source).toMatchObject({
      principal: 'dbid:reader',
      namespace: 'home-ns',
      root
    })
    expect(JSON.stringify(saved)).not.toContain('private-control-token')
    expect(JSON.stringify(saved)).not.toContain('not-authorized-team-root')
  })
for (const resumed of [false, true])
  for (const changed of ['account', 'home', 'revoked', 'scope'])
    it(`blocks ${changed} before payload/destination, resumed=${resumed}`, async () => {
      const f = await fixture()
      const original = structuredClone({
        source: f.plan.source,
        destination: f.plan.destination
      })
      if (changed === 'account') f.state.account = 'dbid:other'
      if (changed === 'home') f.state.home = 'another-home'
      if (changed === 'revoked') f.state.accountStatus = 403
      const source =
        resumed || changed === 'scope'
          ? f.connect(
              changed === 'scope'
                ? approved.filter((s) => s !== 'account_info.read')
                : approved
            )
          : f.source
      const work = resumed
        ? new TransferCoordinator(f.storage, f.lease).executeBytes(
            f.plan,
            source,
            f.target
          )
        : f.engine.executeBytes(f.plan, source, f.target)
      await expect(work).rejects.toThrow(/changed|reconnect|consent/i)
      expect(f.downloads).not.toHaveBeenCalled()
      expect(f.target.writeFile).not.toHaveBeenCalled()
      expect(
        (await readStoredCheckpoint(f.storage, f.plan.id))!.plan
      ).toMatchObject(original)
    })
for (const resumed of [false, true])
  for (const change of ['rename', 'move', 'revision'])
    it(`rejects fresh ${change} evidence without payload/native effects, resumed=${resumed}`, async () => {
      const f = await fixture(change === 'move' ? 'id:photos' : 'root')
      if (change === 'rename') {
        f.state.parentName = 'Renamed'
        f.state.path = '/Renamed/empty.bin'
      }
      if (change === 'move') {
        f.state.parent = 'id:outside'
        f.state.parentName = 'Outside'
        f.state.path = '/Outside/empty.bin'
      }
      if (change === 'revision') f.state.revision = 'changed'
      const results = resumed
        ? await new TransferCoordinator(f.storage, f.lease).executeBytes(
            f.plan,
            f.connect(),
            f.target
          )
        : await f.engine.executeBytes(f.plan, f.source, f.target)
      expect(results[0]!).toMatchObject({
        success: false,
        item: {
          outcome: {
            kind: OUTCOME.knownNotCommitted,
            reason: NOT_COMMITTED.freshReviewRequired
          }
        }
      })
      expect(f.downloads).not.toHaveBeenCalled()
      expect(f.target.writeFile).not.toHaveBeenCalled()
    })
