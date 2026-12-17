<script setup lang="ts">
// App-level stand-in for shadcn's <SidebarTrigger>, whose icon is hardcoded
// regular. Ours goes duotone while the flag ⌘B flips is on (see AppShell's
// onProviderOpen): expanded when pinned, shown when unpinned, so a visible
// rail reads "on" too. shadcn's `open` alone means full width only.
import { useSidebar } from "@/components/ui/sidebar"
import { IconPanelLeftSimple } from "@/data/icons"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import { storeToRefs } from "pinia"

const { t } = useI18n()
const { toggleSidebar, openMobile, isMobile } = useSidebar()
const { sidebarOpen, sidebarPinned, sidebarExpanded } = storeToRefs(
  useUiPreferencesStore()
)
const on = computed(() =>
  isMobile.value
    ? openMobile.value
    : sidebarPinned.value
      ? sidebarExpanded.value
      : sidebarOpen.value
)
</script>

<template>
  <Button
    data-sidebar="trigger"
    data-slot="sidebar-trigger"
    variant="ghost"
    size="icon-sm"
    :aria-label="t('components.ui.toggleSidebar')"
    @click="toggleSidebar"
  >
    <IconPanelLeftSimple
      class="cn-rtl-flip"
      :weight="on ? 'duotone' : 'regular'"
    />
  </Button>
</template>
