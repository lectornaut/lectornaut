<script lang="ts" setup>
import { IconDownload, IconRefreshCw } from "@/data/icons"
import {
  downloadAndInstallUpdate,
  lastCheckResult,
  restartToApplyUpdate,
  updateDownloadBytes,
  updateDownloadPercent,
  updateStage,
} from "@/modules/updater"

const { t } = useI18n()

const visible = computed(() => updateStage.value !== "idle")
const downloading = computed(() => updateStage.value === "downloading")

const toMB = (bytes: number) => (bytes / 1024 / 1024).toFixed(2)

const tooltip = computed(() => {
  if (downloading.value) {
    // Content length can be unknown until the first chunk; no 0% lie then.
    return updateDownloadBytes.value.total > 0
      ? t("updater.downloadingProgress", {
          percent: updateDownloadPercent.value,
        })
      : t("updater.downloading")
  }
  if (updateStage.value === "ready") return t("updater.downloaded")
  const version = lastCheckResult.value?.version
  return version
    ? t("updater.versionAvailable", { version })
    : t("updater.updateAvailable")
})

const detail = computed(() => {
  if (downloading.value) {
    const { downloaded, total } = updateDownloadBytes.value
    return total > 0
      ? t("updater.downloadProgress", {
          downloaded: toMB(downloaded),
          total: toMB(total),
        })
      : null
  }
  if (updateStage.value === "ready") return t("updater.restartToApply")
  return null
})

async function handleClick() {
  // Not `disabled` while downloading: a disabled button gets no pointer
  // events, which would keep the progress tooltip from ever opening.
  if (downloading.value) return

  if (updateStage.value === "ready") {
    await restartToApplyUpdate()
    return
  }

  const update = lastCheckResult.value?.update
  if (!update) return

  try {
    await downloadAndInstallUpdate(update)
  } catch (error) {
    console.error("Error downloading update:", error)
  }
}
</script>

<template>
  <TooltipProvider v-if="visible">
    <Tooltip>
      <TooltipTrigger as-child>
        <Button
          v-motion-fade
          size="icon-sm"
          :aria-label="tooltip"
          :aria-busy="downloading"
          :aria-disabled="downloading"
          @click="handleClick"
        >
          <Spinner v-if="downloading" />
          <IconRefreshCw v-else-if="updateStage === 'ready'" />
          <IconDownload v-else />
        </Button>
      </TooltipTrigger>
      <TooltipContent class="flex flex-col">
        <span class="tabular-nums">{{ tooltip }}</span>
        <span v-if="detail" class="tabular-nums opacity-70">{{ detail }}</span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
