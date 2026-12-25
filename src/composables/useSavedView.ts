import {
  readSavedView,
  savedViewKey,
  writeSavedView,
} from "@/helpers/savedView"
import { useAuthStore } from "@/stores/authStore"
import { computed, watch, type WritableComputedRef } from "vue"

/**
 * Keeps a list's view choices across reloads, per account and workspace on this
 * device. `view` reads and writes them as one JSON-safe object; switching
 * workspace swaps in that workspace's own.
 */
export function useSavedView<T extends object>(
  name: string,
  view: WritableComputedRef<T>
): void {
  const authStore = useAuthStore()
  const defaults = view.value
  const key = computed(() =>
    savedViewKey(name, {
      uid: authStore.currentUser?.uid,
      teamId: authStore.currentTeamId,
      workspaceId: authStore.currentWorkspaceId,
    })
  )

  watch(
    key,
    (at) => {
      view.value = { ...defaults, ...readSavedView<Partial<T>>(at) }
    },
    { immediate: true, flush: "sync" }
  )
  watch(view, (value) => writeSavedView(key.value, value), { deep: true })
}
