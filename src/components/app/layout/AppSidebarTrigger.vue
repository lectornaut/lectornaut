<script setup lang="ts">
// App-level stand-in for shadcn's <SidebarTrigger>, whose icon is hardcoded
// regular. Ours goes duotone while the sidebar (or its mobile sheet) is open.
import { useSidebar } from "@/components/ui/sidebar"
import { IconPanelLeftSimple } from "@/data/icons"

const { t } = useI18n()
const { toggleSidebar, open, openMobile, isMobile } = useSidebar()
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
      :weight="(isMobile ? openMobile : open) ? 'duotone' : 'regular'"
    />
  </Button>
</template>
