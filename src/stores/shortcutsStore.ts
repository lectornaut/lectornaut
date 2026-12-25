/**
 * Shortcuts Store
 * ===============
 *
 * Owns the per-user custom keyboard-shortcut overrides — the user's remapping
 * of in-app hotkeys on top of the built-in defaults. Backed by the `overrides`
 * subfield of the per-user `users/{uid}/settings/shortcuts` document, so a
 * user's remaps follow them across devices.
 *
 * Every edit lands in a `useStorage` ref instantly, and `useSyncedRecord` keeps
 * it in step with Firestore one shortcut at a time, so remaps made on two
 * devices don't replace each other. The write is a FULL-document replace
 * (`merge: false`): a merge can never delete map keys, so per-row resets and
 * reset-all would come back on the next snapshot. The server enforces this
 * (`validateUserShortcutsPayload` in functions/src/syncSettlement.ts). The
 * OS-level re-registration of hotkeys is handled reactively by
 * `useGlobalHotkeys`, which observes `shortcutOverrides`; this store only
 * owns the data.
 *
 * Extracted from the former `settingsStore` "user settings" monolith as phase 1
 * of its split, mirroring the layoutStore → tabs/nav/ui split. Its Firestore
 * doc, persistence idiom, and consumers (Shortcuts.vue, useGlobalHotkeys,
 * useShortcutKeys) are disjoint from the theme/notification/preference concerns.
 */

import { useSyncedRecord } from "@/composables/useSyncedRecord"
import { defaultShortcutOverrides } from "@/helpers/defaults"
import { isDefaultHotkey } from "@/helpers/shortcuts"
import { firestore } from "@/modules/firebase"
import { useDocumentQuery } from "@/utils/firebase/firebase-query"
import { mutateSetDocument } from "@/utils/firebase/firebase-sync-engine"
import { useStorage } from "@vueuse/core"
import { doc } from "firebase/firestore"
import { defineStore } from "pinia"
import { useCurrentUser } from "vuefire"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

export const useShortcutsStore = defineStore("shortcuts", () => {
  const user = useCurrentUser()

  // ==========================================================================
  // State (localStorage-authoritative, mirrored to Firestore)
  // ==========================================================================

  const shortcutOverrides = useStorage<Record<string, string>>(
    "shortcutOverrides",
    { ...defaultShortcutOverrides },
    undefined,
    { listenToStorageChanges: false }
  )

  // ==========================================================================
  // Firestore document ref + read
  // ==========================================================================

  const shortcutsDocRef = computed(() => {
    if (!user.value?.uid) return null
    return doc(firestore, "users", user.value.uid, "settings", "shortcuts")
  })

  const { data: shortcutsDocData, isLoading: shortcutsPending } =
    useDocumentQuery(shortcutsDocRef)

  // ==========================================================================
  // Sync
  // ==========================================================================

  useSyncedRecord({
    name: "shortcuts",
    local: computed({
      get: () => shortcutOverrides.value,
      set: (values) => {
        shortcutOverrides.value = values as Record<string, string>
      },
    }),
    defaults: defaultShortcutOverrides,
    removable: true,
    saved: () => {
      if (shortcutsDocData.value === undefined) return undefined
      const overrides = isRecord(shortcutsDocData.value)
        ? shortcutsDocData.value.overrides
        : null
      return isRecord(overrides) ? (overrides as Record<string, string>) : null
    },
    canWrite: () => shortcutsDocRef.value !== null,
    write: async (_changed, overrides) => {
      if (!shortcutsDocRef.value) return false
      try {
        await mutateSetDocument(
          shortcutsDocRef.value,
          { overrides },
          { source: "settings.shortcuts.persist", merge: false }
        )
        return true
      } catch (error) {
        console.error(
          "[shortcutsStore] Failed to sync shortcut overrides:",
          error
        )
        return false
      }
    },
    source: "settings.shortcuts.persist",
  })

  // Global hotkeys re-register reactively from `shortcutOverrides` via
  // `useGlobalHotkeys`; no manual rebind needed here.

  // ==========================================================================
  // Actions
  // ==========================================================================

  function updateShortcutOverride(shortcutId: string, hotkeys: string): void {
    if (isDefaultHotkey(shortcutId, hotkeys)) {
      resetShortcutOverride(shortcutId)
      return
    }

    shortcutOverrides.value = {
      ...shortcutOverrides.value,
      [shortcutId]: hotkeys,
    }
  }

  function resetShortcutOverride(shortcutId: string): void {
    const { [shortcutId]: _, ...rest } = shortcutOverrides.value
    shortcutOverrides.value = rest
  }

  function resetAllShortcutOverrides(): void {
    shortcutOverrides.value = { ...defaultShortcutOverrides }
  }

  // ==========================================================================
  // Computed
  // ==========================================================================

  const isShortcutsLoading = computed(() => shortcutsPending.value)

  const hasCustomShortcuts = computed(
    () => Object.keys(shortcutOverrides.value).length > 0
  )

  return {
    // State
    shortcutOverrides,
    isShortcutsLoading,
    hasCustomShortcuts,

    // Actions
    updateShortcutOverride,
    resetShortcutOverride,
    resetAllShortcutOverrides,
  }
})
