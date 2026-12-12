import {
  addFile,
  addFolder,
  emptyTree,
  type LocalTree
} from '@sozos/local-files'

/**
 * The pick a person is building, one pick at a time.
 *
 * A drop answers with a tree of its own, and a second drop is the same person adding
 * to the same review: dropping `Photos` and then `Photos/2024` is one selection with
 * one root, not two selections to choose between. Merging is therefore additive, and
 * what makes it safe is the path — the key a saved import matches rows by.
 *
 * The answer is a new tree holding the files of both. It is not the tree it was
 * given: a caller that keeps the answer as state has to see a new value, or the
 * second pick would leave the screen showing the first.
 */
export function mergeSelection(
  held: LocalTree | null,
  incoming: LocalTree
): LocalTree {
  const merged = emptyTree()
  for (const [path, file] of held?.files ?? []) addFile(merged, path, file)
  for (const folder of held?.folders ?? []) addFolder(merged, folder)
  for (const root of held?.roots ?? []) merged.roots.add(root)
  for (const [path, file] of incoming.files) addFile(merged, path, file)
  for (const folder of incoming.folders) addFolder(merged, folder)
  for (const root of incoming.roots) merged.roots.add(root)
  return merged
}

/** A selection with nothing in it, for a control that has not been used yet. */
export function emptySelection(): LocalTree {
  return emptyTree()
}
