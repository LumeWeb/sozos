import { expect, it } from 'vitest'
import { appKeys } from '../storage'

it('keeps this app keys and removes the prefix the driver added', () => {
  const raw = [
    'sozos:transfer:job',
    'sozos:transfer-item:job:00000000',
    'another-app:transfer:job',
    'sozos2:transfer:job',
    7
  ]
  expect(appKeys(raw)).toEqual(['transfer:job', 'transfer-item:job:00000000'])
})

it('strips one prefix and keeps a key that starts with a colon after it', () => {
  expect(appKeys(['sozos::odd'])).toEqual([':odd'])
})
