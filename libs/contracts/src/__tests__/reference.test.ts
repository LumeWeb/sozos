import { expect, it } from 'vitest'
import { validReference } from '../reference'

const source = {
  objectId: 'object-1',
  size: 10,
  metadata: [123, 34, 125]
}
const request = (patch: Record<string, unknown> = {}) => ({
  source,
  policy: { metadata: { kind: 'preserve' }, conflict: 'allow-native-upsert' },
  ...patch
})

it('accepts a copy request that says only what it means', () => {
  expect(validReference(request())).toBe(true)
  expect(
    validReference({
      source,
      policy: {
        metadata: { kind: 'replace', bytes: [1, 2] },
        conflict: 'allow-native-upsert'
      }
    })
  ).toBe(true)
  // A zero-byte object is still an object.
  expect(validReference({ ...request(), source: { ...source, size: 0 } })).toBe(
    true
  )
})

it('refuses a request that carries more than the shape allows', () => {
  const cases: [string, unknown][] = [
    ['not an object', 'reference'],
    ['an array', [request()]],
    ['null', null],
    ['an unknown top-level field', request({ extra: true })],
    ['an unknown source field', request({ source: { ...source, path: '/x' } })],
    ['an empty object id', request({ source: { ...source, objectId: '' } })],
    ['a fractional size', request({ source: { ...source, size: 1.5 } })],
    ['a negative size', request({ source: { ...source, size: -1 } })],
    [
      'metadata that is not bytes',
      request({ source: { ...source, metadata: [256] } })
    ],
    ['a missing policy', { source }],
    [
      'a conflict other than the native upsert',
      request({
        policy: { conflict: 'create-only', metadata: { kind: 'preserve' } }
      })
    ],
    [
      'a metadata mode that is not one of two',
      request({
        policy: { conflict: 'allow-native-upsert', metadata: { kind: 'merge' } }
      })
    ],
    [
      'replace without bytes',
      request({
        policy: {
          conflict: 'allow-native-upsert',
          metadata: { kind: 'replace' }
        }
      })
    ],
    [
      'an unknown policy field',
      request({
        policy: {
          conflict: 'allow-native-upsert',
          metadata: { kind: 'preserve' },
          extra: 1
        }
      })
    ]
  ]
  for (const [label, value] of cases)
    expect(validReference(value), label).toBe(false)
})
