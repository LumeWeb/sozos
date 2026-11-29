/** Test-only dump of every stored record belonging to one job. */
/* oxlint-disable typescript/no-explicit-any -- fixtures exist to mutate corrupt records */
import type { Storage } from 'unstorage'
type CorruptiblePlan = any
export async function jobRecords(
  storage: Storage,
  id: string
): Promise<Record<string, unknown>> {
  const keys = (await storage.getKeys())
    .filter(
      (key) =>
        key === `transfer:${id}` ||
        key === `transfer-plan:${id}` ||
        key.startsWith(`transfer-item:${id}:`)
    )
    .sort()
  const out: Record<string, unknown> = {}
  // oxlint-disable-next-line no-await-in-loop -- a fixture is read back key by key so the recorded shape keeps its order
  for (const key of keys) out[key] = await storage.getItem(key)
  return out
}

/** Test-only: mutate the stored plan record without writer validation. */
export async function corruptPlan(
  storage: Storage,
  id: string,
  mutate: (plan: CorruptiblePlan) => void
): Promise<void> {
  const stored = await storage.getItem<unknown>(`transfer-plan:${id}`)
  const plan = structuredClone(stored) as CorruptiblePlan
  mutate(plan)
  await storage.setItem(`transfer-plan:${id}`, plan)
}
/** Test-only: overwrite the stored header, including field injection. */
export async function corruptHeader(
  storage: Storage,
  id: string,
  patch: Record<string, unknown>
): Promise<void> {
  const stored = (await storage.getItem<unknown>(`transfer:${id}`)) as any
  await storage.setItem(`transfer:${id}`, { ...stored, ...patch })
}
/** Item-record key for one index. */
export const recordKey = (id: string, index = 0): string =>
  `transfer-item:${id}:${String(index).padStart(8, '0')}`
