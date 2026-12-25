import { useStorage } from "@vueuse/core"
import { watch } from "vue"
import { useCurrentUser } from "vuefire"

/**
 * Synced settings are mirrored in localStorage under fixed keys, because the
 * theme and layout must paint before auth has said who is signed in. The mirror
 * therefore remembers whose it is: when a different account signs in, `reset`
 * puts it back to defaults before that account's saved settings load, so nobody
 * inherits (and then saves) the previous person's.
 *
 * Call it BEFORE the store's inbound watch. It runs synchronously so the reset
 * always comes first.
 */
export function useAccountSettings(name: string, reset: () => void): void {
  const user = useCurrentUser()
  // Each window resets its own copy, so another window's reset mustn't mark
  // this one as already done.
  const owner = useStorage(`${name}.owner`, "", undefined, {
    listenToStorageChanges: false,
  })
  watch(
    () => user.value?.uid,
    (uid) => {
      if (!uid || owner.value === uid) return
      if (owner.value) reset()
      owner.value = uid
    },
    { immediate: true, flush: "sync" }
  )
}
