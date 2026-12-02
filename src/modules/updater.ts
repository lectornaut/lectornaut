import { toast } from "@/helpers/toast"
import { i18n } from "@/modules/i18n"
import { relaunch } from "@tauri-apps/plugin-process"
import { check, type Update } from "@tauri-apps/plugin-updater"

const t = i18n.global.t

export type UpdateCheckResult = {
  status: "up-to-date" | "available"
  version?: string
  update?: Update
}

/** Lifecycle of the update the UI can act on, shared across every surface. */
export type UpdateStage = "idle" | "available" | "downloading" | "ready"

const lastCheckResult = shallowRef<UpdateCheckResult | null>(null)
const isCheckingForUpdates = ref(false)
const updateStage = ref<UpdateStage>("idle")
const updateDownloadPercent = ref(0)
const updateDownloadBytes = ref({ downloaded: 0, total: 0 })

export {
  isCheckingForUpdates,
  lastCheckResult,
  updateDownloadBytes,
  updateDownloadPercent,
  updateStage,
}

/** Bytes as megabytes with two decimals, for download progress labels. */
export const toMB = (bytes: number) => (bytes / 1024 / 1024).toFixed(2)

/**
 * Bytes line for an in-flight download ("12.00 MB / 45.38 MB"), shared by the
 * toolbar and settings. With no Content-Length it falls back to bytes so far,
 * and to null before the first chunk.
 */
export const updateDownloadDetail = computed(() => {
  const { downloaded, total } = updateDownloadBytes.value
  if (total > 0)
    return t("updater.downloadProgress", {
      downloaded: toMB(downloaded),
      total: toMB(total),
    })
  return downloaded > 0
    ? t("updater.downloadedSoFar", { downloaded: toMB(downloaded) })
    : null
})

/**
 * Restarts the app so a downloaded update takes effect
 */
export const restartToApplyUpdate = async () => {
  try {
    await relaunch()
  } catch (error) {
    // Never fail silently: a missing `process:allow-restart` capability
    // used to make this a dead button.
    console.error("Error restarting to apply update:", error)
    toast.error(t("updater.failed"))
  }
}

/**
 * Downloads and installs the given update with progress toasts.
 *
 * Pass `fromToastId` when the download was started from an existing toast
 * (the "update available" one) to turn that toast into the progress toast
 * instead of opening a second one.
 */
export const downloadAndInstallUpdate = async (
  update: Update,
  { fromToastId }: { fromToastId?: string | number } = {}
) => {
  // Every surface (toast, toolbar, settings) can trigger this; never run two
  // downloads at once or re-download one that's already installed.
  if (updateStage.value === "downloading" || updateStage.value === "ready") {
    // The calling toast was kept open for progress that isn't coming; the
    // download already has its own toast and the toolbar button.
    if (fromToastId !== undefined) toast.dismiss(fromToastId)
    return
  }

  let downloaded = 0
  let contentLength = 0

  // One toast for the whole download, updated in place. Sonner merges each
  // update into the existing toast and measures its height only once, on
  // mount, so every state below carries a description line to keep that
  // height stable.
  let toastId = fromToastId
  const showProgress = (title: string, description: string) => {
    toastId = toast.loading(title, {
      id: toastId,
      // Fixed-width digits so the ticking percent/MB don't jitter the toast.
      class: "tabular-nums",
      description,
      // Drop what a reused toast carried over: its buttons, timer and
      // countdown bar don't belong on a progress toast.
      action: undefined,
      cancel: undefined,
      duration: undefined,
      style: undefined,
    })
  }

  // Started from a toast: turn it into progress right away so the click has
  // visible feedback. Otherwise the toast opens on the first event below.
  if (fromToastId !== undefined)
    showProgress(
      t("updater.downloading"),
      t("updater.versionLabel", { version: update.version })
    )

  updateStage.value = "downloading"
  updateDownloadPercent.value = 0
  updateDownloadBytes.value = { downloaded: 0, total: 0 }

  try {
    await update.downloadAndInstall((event) => {
      switch (event.event) {
        case "Started":
          contentLength = event.data.contentLength ?? 0
          updateDownloadBytes.value = { downloaded: 0, total: contentLength }
          showProgress(
            t("updater.downloading"),
            // The size comes from the response's Content-Length, which some
            // hosts (redirects, compressed responses) leave out.
            contentLength > 0
              ? t("updater.startedDownloading", { total: toMB(contentLength) })
              : t("updater.versionLabel", { version: update.version })
          )
          break
        case "Progress":
          downloaded += event.data.chunkLength
          updateDownloadBytes.value = { downloaded, total: contentLength }
          if (contentLength > 0) {
            const percent = Math.round((downloaded / contentLength) * 100)
            updateDownloadPercent.value = percent
            showProgress(
              t("updater.downloadingProgress", { percent }),
              t("updater.downloadProgress", {
                downloaded: toMB(downloaded),
                total: toMB(contentLength),
              })
            )
          } else {
            // Unknown total: no percent, but still show bytes so it visibly
            // moves instead of sitting on "Downloading update...".
            showProgress(
              t("updater.downloading"),
              t("updater.downloadedSoFar", { downloaded: toMB(downloaded) })
            )
          }
          break
        case "Finished":
          // Download done, install still pending: stay in "downloading" and
          // keep the same toast (and its measured height) until it settles.
          updateDownloadPercent.value = 100
          showProgress(
            t("updater.installing"),
            t("updater.installingDescription")
          )
          break
      }
    })
  } catch (error) {
    updateStage.value = "available"
    // Timed outcomes open as new toasts: Sonner sets a toast's remaining time
    // once, on mount, so a reused progress toast would close on the wrong
    // schedule and out of step with its countdown bar.
    if (toastId !== undefined) toast.dismiss(toastId)
    toast.error(t("updater.failed"), {
      description: t("updater.failedDescription"),
    })
    throw error
  }

  // `Finished` fires when the download ends, before the install; only offer
  // a restart once the promise settles and the update is actually installed.
  updateDownloadPercent.value = 100
  updateStage.value = "ready"
  // A new toast, like the failure one above, so its 10s timer starts fresh.
  if (toastId !== undefined) toast.dismiss(toastId)
  toast.success(t("updater.ready", { version: update.version }), {
    description: t("updater.restartToFinish"),
    action: {
      label: t("updater.restart"),
      onClick: restartToApplyUpdate,
    },
    // An action makes it a long toast (helpers/toast); it needn't persist,
    // the toolbar update button stays as the way back.
  })
}

/**
 * Checks for updates and returns the result
 */
export const checkForUpdates = async (): Promise<UpdateCheckResult> => {
  isCheckingForUpdates.value = true

  try {
    const update = await check()

    if (update) {
      const result: UpdateCheckResult = {
        status: "available",
        version: update.version,
        update,
      }

      lastCheckResult.value = result
      // A download already in flight (or finished) outranks a fresh check.
      if (updateStage.value === "idle") updateStage.value = "available"
      return result
    }

    const result: UpdateCheckResult = { status: "up-to-date" }
    lastCheckResult.value = result
    if (updateStage.value === "available") updateStage.value = "idle"
    return result
  } finally {
    isCheckingForUpdates.value = false
  }
}

/**
 * Initializes the Tauri updater
 * Checks for updates, notifies the user, and handles the download/install process
 */
export const initUpdater = async () => {
  try {
    const result = await checkForUpdates()

    if (result.status === "available" && result.update) {
      const update = result.update
      const availableToastId = toast.info(
        t("updater.versionAvailable", { version: result.version }),
        {
          description: t("updater.newVersionAvailable"),
          // A decision toast: its actions make it a long toast
          // (helpers/toast); it needn't persist, the toolbar update button
          // stays as the way back.
          action: {
            label: t("updater.update"),
            onClick: async (event) => {
              // Sonner closes a toast after its action runs unless the click
              // is prevented; keep it and turn it into the download progress.
              event.preventDefault()
              try {
                await downloadAndInstallUpdate(update, {
                  fromToastId: availableToastId,
                })
              } catch (error) {
                // The failure toast is already shown; don't leak a rejection.
                console.error("Error downloading update:", error)
              }
            },
          },
          cancel: { label: t("updater.later"), onClick: () => {} },
        }
      )
    }
  } catch (error) {
    console.error("Error checking for updates:", error)
  }
}
