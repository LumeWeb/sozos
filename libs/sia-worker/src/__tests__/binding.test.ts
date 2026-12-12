import { SelectionKind } from '@sozos/contracts'
import { expect, it, vi } from 'vitest'
import { createSiaPackedWriter } from '../binding'

const app = {
  id: new Uint8Array(32),
  name: 'test',
  description: 'test',
  serviceUrl: 'https://example.invalid'
}
function port() {
  return {
    account: vi.fn(async () => ({
      accountKey: 'public-account',
      app: { id: '00'.repeat(32) },
      maxPinnedData: 0n,
      pinnedData: 0n,
      remainingStorage: 0n
    })),
    appKey: () => ({ publicKey: () => 'public-credential' }),
    uploadPacked: vi.fn(),
    updateObjectMetadata: vi.fn(),
    pinObject: vi.fn()
  }
}
it('queries installed SDK-shaped account and credential observations inside its owner, binding deployment/app distinctly', async () => {
  const sdk = port()
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid/',
    app
  )
  expect(await session.describe!()).toEqual({
    adapter: 'sia-storage',
    deployment: 'https://example.invalid',
    principal: 'public-account',
    namespace: '00'.repeat(32),
    root: 'objects',
    applicationId: '00'.repeat(32),
    credentialPublicId: 'public-credential'
  })
  expect(sdk.account).toHaveBeenCalledTimes(2)
  expect(sdk.uploadPacked).not.toHaveBeenCalled()
})
for (const failure of ['account', 'app'])
  it(`returns no usable Sia session on ${failure} query failure/mismatch`, async () => {
    const sdk = port()
    if (failure === 'account')
      sdk.account.mockRejectedValue(new Error('account unavailable'))
    else
      sdk.account.mockResolvedValue({
        accountKey: 'account',
        app: { id: 'wrong-app' },
        maxPinnedData: 0n,
        pinnedData: 0n,
        remainingStorage: 0n
      })
    await expect(
      createSiaPackedWriter(sdk, 'https://example.invalid', app)
    ).rejects.toThrow()
    expect(sdk.uploadPacked).not.toHaveBeenCalled()
  })
it('inspects existing file versions only through the bound destination account', async () => {
  const sdk = {
    ...port(),
    objectEventSummaries: vi.fn(
      async (_cursor: { id: string; after: Date } | null, _limit: number) => [
        {
          id: 'object-1',
          deleted: false,
          updatedAt: new Date(1),
          object: {
            metadata: new TextEncoder().encode(
              JSON.stringify({
                version: 1,
                kind: SelectionKind.File,
                id: 'file-1',
                name: 'a.mp4',
                directory: '/Photos',
                type: 'video/mp4',
                hash: `sha256:${'a'.repeat(64)}`,
                size: 10,
                createdAt: 1,
                updatedAt: 5,
                trashedAt: null
              })
            ),
            free: vi.fn()
          },
          free: vi.fn()
        }
      ]
    )
  }
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  expect(await session.inspectExisting?.(['/Photos/a.mp4'])).toMatchObject([
    { id: 'object-1', path: '/Photos/a.mp4' }
  ])
  expect(await session.inspectExisting?.(['/unrelated'])).toEqual([])
  // Both questions were the same one: nothing has written since the scan above, so
  // the second answer comes from it rather than from another listing. The cursor it
  // would have sent is proved where the scanner lives.
  expect(sdk.objectEventSummaries).toHaveBeenCalledOnce()
  expect(sdk.objectEventSummaries.mock.calls[0]?.[0]).toBeNull()
  expect(sdk.account).toHaveBeenCalledTimes(5)
  expect(sdk.uploadPacked).not.toHaveBeenCalled()
})

it('chooses the app-visible version by metadata ID when modification times tie', async () => {
  const event = (objectId: string, metadataId: string) => ({
    id: objectId,
    deleted: false,
    updatedAt: new Date(1),
    object: {
      metadata: new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          kind: SelectionKind.File,
          id: metadataId,
          name: 'a.mp4',
          directory: '/Photos',
          type: 'video/mp4',
          hash: `sha256:${'a'.repeat(64)}`,
          size: 10,
          createdAt: 1,
          updatedAt: 5,
          trashedAt: null
        })
      )
    }
  })
  const sdk = {
    ...port(),
    objectEventSummaries: vi.fn(async () => [
      event('z-object', 'a-file'),
      event('a-object', 'z-file')
    ])
  }
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  expect(await session.inspectExisting?.(['/Photos/a.mp4'])).toMatchObject([
    { id: 'z-object', isCurrent: false },
    { id: 'a-object', isCurrent: true }
  ])
})

it('deletes only the requested Sia object through the bound account', async () => {
  const sdk = { ...port(), deleteObject: vi.fn(async (_id: string) => {}) }
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  await session.deleteObject?.('reviewed-current')
  expect(sdk.deleteObject).toHaveBeenCalledExactlyOnceWith('reviewed-current')
  sdk.account.mockResolvedValue({
    accountKey: 'different',
    app: { id: '00'.repeat(32) },
    maxPinnedData: 0n,
    pinnedData: 0n,
    remainingStorage: 0n
  })
  await expect(session.deleteObject?.('another')).rejects.toThrow(
    /connected Sia account changed/i
  )
  expect(sdk.deleteObject).toHaveBeenCalledTimes(1)
})

it('asks the destination again after deleting through it', async () => {
  const sdk = {
    ...port(),
    objectEventSummaries: vi.fn(async () => [
      {
        id: 'object-1',
        deleted: false,
        updatedAt: new Date(1),
        object: {
          metadata: new TextEncoder().encode(
            JSON.stringify({
              version: 1,
              kind: SelectionKind.File,
              id: 'file-1',
              name: 'a.mp4',
              directory: '/Photos',
              type: 'video/mp4',
              hash: `sha256:${'a'.repeat(64)}`,
              size: 10,
              createdAt: 1,
              updatedAt: 5,
              trashedAt: null
            })
          ),
          free: vi.fn()
        },
        free: vi.fn()
      }
    ]),
    deleteObject: vi.fn(async (_id: string) => {})
  }
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  expect(await session.inspectExisting?.(['/Photos/a.mp4'])).toMatchObject([
    { id: 'object-1', path: '/Photos/a.mp4' }
  ])
  await session.deleteObject?.('object-1')
  expect(await session.inspectExisting?.(['/Photos/a.mp4'])).toMatchObject([
    { id: 'object-1', path: '/Photos/a.mp4' }
  ])
  expect(sdk.objectEventSummaries).toHaveBeenCalledTimes(2)
})

it('finds existing metadata through Sia folder normalization without downloading objects', async () => {
  const sdk = {
    ...port(),
    objectEventSummaries: vi.fn(async () => [
      {
        id: 'object-1',
        deleted: false,
        updatedAt: new Date(1),
        object: {
          metadata: new TextEncoder().encode(
            JSON.stringify({
              version: 1,
              kind: SelectionKind.File,
              id: 'file-1',
              name: 'a.mp4',
              directory: '/Photos',
              hash: `sha256:${'a'.repeat(64)}`,
              size: 10,
              updatedAt: 5
            })
          )
        }
      }
    ])
  }
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  expect(await session.inspectExisting?.(['/Photos /a.mp4'])).toMatchObject([
    { id: 'object-1', path: '/Photos /a.mp4' }
  ])
  expect(sdk.uploadPacked).not.toHaveBeenCalled()
})

it('refuses two source paths that collapse to the same Sia folder and name', async () => {
  const sdk = { ...port(), objectEventSummaries: vi.fn(async () => []) }
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  await expect(
    session.inspectExisting?.(['/Photos/a.mp4', '/Photos /a.mp4'])
  ).rejects.toThrow(/same Sia location/i)
  expect(sdk.uploadPacked).not.toHaveBeenCalled()
})

it('rechecks the account before writes, rather than trusting the installation observation', async () => {
  const sdk = port()
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  sdk.account.mockResolvedValue({
    accountKey: 'changed',
    app: { id: '00'.repeat(32) },
    maxPinnedData: 0n,
    pinnedData: 0n,
    remainingStorage: 0n
  })
  await expect(
    session.writePacked(
      new ReadableStream(),
      {
        id: 'a',
        name: 'a',
        type: 'text/plain',
        size: 1 as never,
        directory: '',
        createdAt: 1,
        updatedAt: 1
      },
      { dataShards: 1, parityShards: 1 }
    )
  ).rejects.toThrow('changed')
  expect(sdk.uploadPacked).not.toHaveBeenCalled()
})

it('does not expose a newly changed native account as a usable binding for the old session', async () => {
  const sdk = port()
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  sdk.account.mockResolvedValue({
    accountKey: 'changed',
    app: { id: '00'.repeat(32) },
    maxPinnedData: 0n,
    pinnedData: 0n,
    remainingStorage: 0n
  })
  await expect(session.describe()).rejects.toThrow('changed')
})

it('leaves out the calls an SDK without inventory and deletion cannot answer', async () => {
  const session = await createSiaPackedWriter(
    port(),
    'https://example.invalid/',
    app
  )
  // Presence is how a caller decides an action exists, so an absent capability is
  // absent rather than present and refusing.
  expect(session.inspectExisting).toBeUndefined()
  expect(session.deleteObject).toBeUndefined()
  expect(Object.keys(session)).toEqual([
    'describe',
    'account',
    'writePacked',
    'writeGroup',
    'dispose'
  ])
})

it('offers the account’s usage, re-checked against the binding it was approved for', async () => {
  const sdk = port()
  Object.assign(sdk, {
    account: vi.fn(async () => ({
      accountKey: 'public-account',
      app: { id: '00'.repeat(32) },
      maxPinnedData: 20n,
      pinnedData: 5n,
      remainingStorage: 15n
    }))
  })
  const session = await createSiaPackedWriter(
    sdk,
    'https://example.invalid',
    app
  )
  // Advertised only because the native session answered for an account.
  expect(typeof session.account).toBe('function')
  expect(await session.account!()).toEqual({
    limitBytes: 20,
    pinnedBytes: 5,
    freeBytes: 15
  })
  // A native account that changed under the session cannot answer: the figures
  // would belong to an account nobody reviewed.
  sdk.account.mockResolvedValue({
    accountKey: 'different',
    app: { id: '00'.repeat(32) },
    maxPinnedData: 20n,
    pinnedData: 0n,
    remainingStorage: 20n
  })
  await expect(session.account!()).rejects.toThrow(/changed|reconnect/i)
})
