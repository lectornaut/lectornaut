/**
 * Form drafts over shared data. A draft is compared with its BASELINE (the
 * values it was seeded from), never with the live data: once live data moves,
 * an untouched draft would look edited, stop refreshing, and undo someone
 * else's change on save.
 */

const isSame = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/** The top-level fields the user changed since the draft was seeded. */
export function changedFields<T extends object>(
  draft: T,
  baseline: T
): Partial<T> {
  const changed: Partial<T> = {}
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (!isSame(draft[key], baseline[key])) changed[key] = draft[key]
  }
  return changed
}

export const hasChanges = <T extends object>(draft: T, baseline: T): boolean =>
  Object.keys(changedFields(draft, baseline)).length > 0

/**
 * Move a draft onto newer data, keeping only what the user changed. Fields in
 * `nested` (maps of independent toggles) are carried over key by key.
 */
export function rebaseDraft<T extends object>(
  draft: T,
  baseline: T,
  next: T,
  nested: readonly (keyof T)[] = []
): T {
  const rebased: T = { ...next, ...changedFields(draft, baseline) }
  for (const key of nested) {
    rebased[key] = {
      ...next[key],
      ...changedFields(draft[key] as object, baseline[key] as object),
    } as T[keyof T]
  }
  return rebased
}
