<script lang="ts" setup>
import type { ThemeId } from "@/helpers/defaults"
import {
  getCurrentTauriWindow,
  isMainTauriWindow,
  isTauri,
} from "@/composables/usePlatform"
import { FILE_CAPTURE_WINDOW_LABEL } from "@/modules/fileCapture"
import { emitter } from "@/modules/mitt"
import { state, store } from "@/modules/theme"
import { useRegisterSW } from "virtual:pwa-register/vue"
import { TOAST_DURATION, toast } from "@/helpers/toast"

const { t } = useI18n()

const currentWindowLabel = shallowRef<string | null>(null)
const isFileCaptureWindow = computed(
  () => currentWindowLabel.value === FILE_CAPTURE_WINDOW_LABEL
)

const visibility = useDocumentVisibility()
const isDark = usePreferredDark()

const favicon = computed(() => {
  if (import.meta.env.DEV) {
    return "/favicon-dev.svg"
  }
  if (visibility.value === "hidden") {
    return "/favicon-invisible.svg"
  }
  return isDark.value ? "/favicon-dark.svg" : "/favicon.svg"
})

useFavicon(favicon)

const sonnerTheme = computed(() => {
  if (state.value === "dark") return "dark"
  if (state.value === "light") return "light"
  return "system"
})

useHead({
  meta: [
    {
      name: "theme-color",
      content: () =>
        state.value === "light"
          ? "oklch(98.5% 0.001 106.423)"
          : "oklch(21% 0.006 285.885)",
    },
  ],
})

emitter.on("Theme.Change", (newTheme) => {
  store.value = newTheme as ThemeId
})

const { offlineReady, needRefresh, updateServiceWorker } = useRegisterSW()

watch(offlineReady, (value) => {
  if (!value) return
  toast.success(t("components.globalActions.toasts.offlineReady.title"), {
    id: "pwa-offline-ready",
    description: t("components.globalActions.toasts.offlineReady.description"),
    action: {
      label: t("components.globalActions.toasts.offlineReady.action"),
      onClick: () => {
        offlineReady.value = false
      },
    },
    onDismiss: () => {
      offlineReady.value = false
    },
    onAutoClose: () => {
      offlineReady.value = false
    },
  })
})

watch(needRefresh, (value) => {
  if (!value) return
  toast.info(t("components.globalActions.toasts.needRefresh.title"), {
    id: "pwa-need-refresh",
    duration: TOAST_DURATION.persistent,
    // description: t("components.globalActions.toasts.needRefresh.description"),
    action: {
      label: t("components.globalActions.toasts.needRefresh.action"),
      onClick: () => updateServiceWorker(),
    },
    onDismiss: () => {
      needRefresh.value = false
    },
  })
})

const online = useOnline()
const OFFLINE_TOAST_ID = "app-offline"

watch(online, (value) => {
  // Offline is a standing state: hold its toast until the connection is back,
  // then swap it for a brief all-clear.
  if (value) {
    toast.dismiss(OFFLINE_TOAST_ID)
    toast.success(t("components.globalActions.toasts.online"), {
      duration: TOAST_DURATION.short,
    })
  } else {
    toast.error(t("components.globalActions.toasts.offline"), {
      id: OFFLINE_TOAST_ID,
      duration: TOAST_DURATION.persistent,
    })
  }
})

// Close keeps Sonner's corner badge position, restyled to the popover surface
// with a muted glyph; `!` beats Sonner's attribute-selector specificity.
// Content grows so action buttons pack right as one group: Sonner gives
// every button `margin-left: auto`, which otherwise splits slack between them.
const toastButton =
  "h-7! rounded-4xl! px-3! text-xs! transition-colors focus-visible:shadow-none! focus-visible:ring-3 focus-visible:ring-ring/30"
const toastOptions = {
  classes: {
    // With a description, pin the icon to the title line (16px icon in a
    // 19.5px line → 2px nudge) instead of centring it on both lines.
    toast:
      "rounded-2xl gap-2! has-data-description:[&>[data-icon]]:mt-0.5! has-data-description:[&>[data-icon]]:self-start",
    content: "min-w-0 flex-1",
    actionButton: `${toastButton} bg-primary! text-primary-foreground! hover:bg-primary/80!`,
    cancelButton: `${toastButton} bg-secondary! text-secondary-foreground! hover:bg-secondary/80!`,
    closeButton:
      "size-5! border-border! bg-popover! text-muted-foreground! transition-colors hover:text-foreground! focus-visible:shadow-none! focus-visible:ring-3 focus-visible:ring-ring/30 [&_svg]:size-3",
  },
}

onMounted(() => {
  if (!isTauri.value) return

  currentWindowLabel.value = getCurrentTauriWindow()?.label ?? null
})
</script>

<template>
  <!-- A modal Reka dialog sets `pointer-events: none` on body and dismisses on
       any document pointerdown/focusin outside it: re-enable toasts and keep
       their events from reaching that listener, so a toast stays usable above
       an open dialog without closing it. -->
  <div @pointerdown.stop @focusin.stop>
    <Sonner
      class="pointer-events-auto"
      close-button
      close-button-position="top-right"
      position="bottom-center"
      :theme="sonnerTheme"
      :toast-options="toastOptions"
      :style="{ '--width': '420px' }"
    />
  </div>
  <ExitTrigger />
  <SessionRevokedDialog />
  <MfaResolverDialog />
  <CloseConfirmDialog v-if="isMainTauriWindow" />
  <FileDropOverlay v-if="!isFileCaptureWindow" />
</template>
