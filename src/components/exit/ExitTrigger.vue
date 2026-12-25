<script lang="ts" setup>
import { logout } from "@/modules/auth"
import { emitter } from "@/modules/mitt"
import { flushOpenSnapshots } from "@/utils/collab/snapshots"
import { promiseTimeout } from "@vueuse/core"
import { drainPendingWrites } from "@/utils/firebase/firebase-sync-engine"

const SYNC_WAIT_MS = 5_000

const { t } = useI18n()

const openExit = ref(false)
/** Changes that couldn't be synced; signing out would drop them. */
const unsyncedCount = ref(0)

watch(openExit, (isOpen) => {
  if (isOpen) unsyncedCount.value = 0
})

const toggleExit = () => {
  openExit.value = !openExit.value
}

// Sync everything first. If something can't be synced, stay open and say so;
// the next click is an informed choice to sign out anyway.
const handleLogout = async () => {
  if (unsyncedCount.value === 0) {
    // Queues the drafts of open documents. Its own promise waits for the
    // server, which `drainPendingWrites` does with a limit.
    void flushOpenSnapshots()
    await promiseTimeout(0)
    unsyncedCount.value = await drainPendingWrites(SYNC_WAIT_MS)
    if (unsyncedCount.value > 0) return false
  }
  await logout()
}

emitter.on("Dialog.Exit.Open", toggleExit)
onBeforeUnmount(() => emitter.off("Dialog.Exit.Open", toggleExit))
</script>

<template>
  <ConfirmAction
    v-model:open="openExit"
    :title="t('pages.exit.dialog.title')"
    :description="
      unsyncedCount > 0
        ? t('pages.exit.dialog.unsynced', { n: unsyncedCount }, unsyncedCount)
        : t('pages.exit.dialog.description')
    "
    :action-label="
      unsyncedCount > 0
        ? t('pages.exit.dialog.logoutAnyway')
        : t('pages.exit.dialog.logout')
    "
    :destructive="unsyncedCount > 0"
    :on-confirm="handleLogout"
  />
</template>
