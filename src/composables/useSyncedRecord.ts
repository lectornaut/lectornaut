import { useAccountSettings } from "@/composables/useAccountSettings"
import { createDebouncedCloudSync } from "@/utils/firebase/firebase-optimistic"
import { watchDebounced } from "@vueuse/core"
import { watch, type WritableComputedRef } from "vue"
import { useCurrentUser } from "vuefire"

type Value = string | number | boolean
export type SyncedValues = Record<string, Value>

// Long enough to collapse a burst of toggles into one write, short enough to
// feel instant.
const PERSIST_DEBOUNCE_MS = 500

/**
 * Keeps a flat set of local settings in step with their saved copy, one key at
 * a time. A key changed here stays ahead of the saved copy until its write is
 * confirmed, while every other key keeps following it. So two devices changing
 * different settings never undo each other, and a value received from another
 * device is never written back.
 */
export function useSyncedRecord(options: {
  /** Names the localStorage mirror's owner and the sync task. */
  name: string
  /** The local values. Setting it assigns every key given. */
  local: WritableComputedRef<SyncedValues>
  defaults: SyncedValues
  /** The saved values; `undefined` while loading, `null` when never saved. */
  saved: () => SyncedValues | null | undefined
  /** The saved copy always holds every key, so one it lacks was removed. */
  removable?: boolean
  canWrite: () => boolean
  /** Writes the changed keys; `undefined` marks a removed one. */
  write: (
    changed: Record<string, Value | undefined>,
    all: SyncedValues
  ) => Promise<boolean>
  source: string
}): void {
  const { name, local, defaults, saved, removable } = options
  const user = useCurrentUser()

  const unsaved = new Set<string>()
  let known = local.value
  let replacing = false
  let started = false

  const replaceLocal = (next: SyncedValues) => {
    const keys = Object.keys({ ...known, ...next })
    if (keys.every((key) => known[key] === next[key])) return
    replacing = true
    local.value = next
    replacing = false
    known = local.value
  }

  useAccountSettings(name, () => {
    replaceLocal(defaults)
    unsaved.clear()
    started = false
  })

  watch(
    local,
    (next) => {
      if (replacing) return
      // A change made signed out belongs to the browser, not to whichever
      // account signs in next.
      if (user.value) {
        for (const key of Object.keys({ ...known, ...next })) {
          if (known[key] !== next[key]) unsaved.add(key)
        }
      }
      known = next
    },
    { flush: "sync" }
  )

  // The saved copy changed while a write was on its way, so once that write
  // lands there may be a newer value to pick up.
  let writing = false
  let savedChanged = false

  const applySaved = () => {
    const values = saved()
    if (values === undefined) return
    if (values) {
      const next: SyncedValues = {}
      for (const key of Object.keys({ ...known, ...values })) {
        const value =
          unsaved.has(key) || (values[key] === undefined && !removable)
            ? known[key]
            : values[key]
        if (value !== undefined) next[key] = value
      }
      replaceLocal(next)
    }
    started = true
  }

  const { trigger } = createDebouncedCloudSync({
    persist: async () => {
      const keys = [...unsaved]
      if (keys.length === 0) return true
      const sent = Object.fromEntries(keys.map((key) => [key, known[key]]))
      writing = true
      savedChanged = false
      try {
        if (!(await options.write(sent, known))) return false
      } finally {
        writing = false
      }
      // Anything changed again while saving stays unsaved for the next write.
      for (const key of keys) {
        if (known[key] === sent[key]) unsaved.delete(key)
      }
      if (savedChanged) applySaved()
      return true
    },
    id: name,
    source: options.source,
    // A full replace built before the saved copy loads would drop what's in it.
    canPersist: () => started && options.canWrite(),
  })

  watch(
    saved,
    () => {
      if (writing) savedChanged = true
      const wasStarted = started
      applySaved()
      // Changes made while it was loading have been waiting for this.
      if (!wasStarted && started && unsaved.size > 0) void trigger()
    },
    { immediate: true }
  )

  watchDebounced(
    local,
    () => {
      if (unsaved.size > 0) void trigger()
    },
    { debounce: PERSIST_DEBOUNCE_MS }
  )
}

/** One flat record over separate refs, for {@link useSyncedRecord}. */
export const assignValues = (
  refs: Record<string, { value: unknown }>,
  values: SyncedValues
): void => {
  for (const [key, ref] of Object.entries(refs)) {
    if (values[key] !== undefined && values[key] !== ref.value) {
      ref.value = values[key]
    }
  }
}

export const readValues = (
  refs: Record<string, { value: unknown }>
): SyncedValues =>
  Object.fromEntries(
    Object.entries(refs).map(([key, ref]) => [key, ref.value as Value])
  )
