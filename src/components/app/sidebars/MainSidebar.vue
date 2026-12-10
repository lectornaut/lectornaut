<script lang="ts" setup>
import { useSidebar } from "@/components/ui/sidebar"
import { useMacOSTrafficLightsVisible } from "@/composables/usePlatform"
import {
  IconChevronRight,
  IconGift,
  IconGrid2X2Plus,
  IconMinus,
  IconPin,
  IconPinOff,
  IconPlus,
  IconX,
} from "@/data/icons"
import { getPlatformSpecialKey } from "@/helpers/shortcuts"
import { useAuthStore } from "@/stores/authStore"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import { storeToRefs } from "pinia"

const props = withDefaults(
  defineProps<{
    preview?: boolean
  }>(),
  {
    preview: false,
  }
)

const { t } = useI18n()
const { open, isMobile, setOpenMobile, toggleSidebar } = useSidebar()
const authStore = useAuthStore()
const { onboarding } = storeToRefs(authStore)
const uiPreferencesStore = useUiPreferencesStore()
const { agentsSidebarVisible, sidebarPinned } = storeToRefs(uiPreferencesStore)

const macOSTrafficLightsVisible = useMacOSTrafficLightsVisible()
const showCollapsedTrigger = computed(
  () =>
    !isMobile.value &&
    sidebarPinned.value &&
    !open.value &&
    !macOSTrafficLightsVisible.value
)

// Navigation owns the edit sheet's state; the context menu below opens it via
// this exposed handle. (Not named `navigation` — that would shadow the
// auto-imported <Navigation /> component in the template.)
const navigationRef = ref<{ openEdit: () => void }>()

// In preview mode (e.g. settings preview) the sidebar must stay fully open and
// non-collapsible; otherwise pin → icon rail, unpin → slide-out offcanvas.
const collapsibleMode = computed<"none" | "icon" | "offcanvas">(() => {
  if (props.preview) return "none"
  return sidebarPinned.value ? "icon" : "offcanvas"
})

function closeSidebarOnMobile() {
  if (isMobile.value) setOpenMobile(false)
}

function togglePinned() {
  sidebarPinned.value = !sidebarPinned.value
}
</script>

<template>
  <ContextMenu>
    <!-- Preview (hover card): drop the trigger's span from layout so the
         card's max-height reaches <Sidebar> and SidebarContent can scroll. -->
    <ContextMenuTrigger :class="{ contents: props.preview }">
      <Sidebar
        :collapsible="collapsibleMode"
        variant="inset"
        class="@container/sidebar relative min-h-0 w-full pt-0 transition-none group-data-[collapsible=icon]:w-full"
        data-tauri-drag-region="deep"
      >
        <!-- <Separator
          orientation="vertical"
          class="absolute left-3 h-full bg-red-400"
        />
        <Separator
          orientation="vertical"
          class="absolute right-3 h-full bg-red-400"
        /> -->
        <div
          v-if="open || props.preview || showCollapsedTrigger"
          v-motion-fade
          class="flex items-center justify-between gap-2 px-2 pt-2"
          :class="{
            'pl-[calc(var(--spacing-macos-window-controls)-(--spacing(2)))]':
              !props.preview && macOSTrafficLightsVisible,
          }"
        >
          <!-- <Separator class="absolute -translate-x-full bg-red-400" /> -->
          <div class="flex items-center gap-2">
            <TooltipProvider v-if="!props.preview">
              <Tooltip>
                <TooltipTrigger as-child>
                  <AppSidebarTrigger v-motion-fade />
                </TooltipTrigger>
                <TooltipContent class="flex items-center gap-2 pr-2">
                  {{ t("components.ui.toggleSidebar") }}
                  <KbdGroup>
                    <Kbd>{{ getPlatformSpecialKey() }}</Kbd>
                    <Kbd>B</Kbd>
                  </KbdGroup>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
          <span
            v-if="!props.preview && open"
            v-motion-fade
            class="hidden items-center @min-[192px]/sidebar:inline-flex"
          >
            <BackForth />
          </span>
        </div>
        <SidebarHeader
          :class="[
            { 'mt-10': !open && !props.preview && !showCollapsedTrigger },
          ]"
        >
          <TeamSwitcher />
          <WorkspaceSwitcher />
        </SidebarHeader>
        <SidebarContent @click.capture="closeSidebarOnMobile">
          <ScrollContainer>
            <Navigation ref="navigationRef" />
          </ScrollContainer>
        </SidebarContent>
        <SidebarFooter v-if="onboarding">
          <SidebarMenu id="tour-onboarding">
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Complete your onboarding"
                class="bg-primary text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground active:bg-destructive active:text-destructive-foreground"
                as-child
              >
                <RouterLink to="/welcome">
                  <IconGift />
                  <span class="truncate"> Complete onboarding </span>
                  <SidebarMenuBadge>
                    <IconChevronRight />
                  </SidebarMenuBadge>
                </RouterLink>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarFooter>
          <Agents v-if="agentsSidebarVisible" />
          <Support />
          <SettingsMenu />
          <CreateMenu />
          <AccountMenu />
        </SidebarFooter>
      </Sidebar>
    </ContextMenuTrigger>
    <ContextMenuContent>
      <ContextMenuItem @click="navigationRef?.openEdit()">
        <IconGrid2X2Plus />
        {{ t("layouts.app.sidebar.edit") }}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <!--
        Single toggle item whose label depends on (a) which dimension is
        being toggled — desktop `open` vs mobile `openMobile` — and (b) the
        pin state, since closing-while-pinned just collapses to the icon
        rail rather than sliding the sidebar offscreen. `toggleSidebar`
        from shadcn's `useSidebar()` already routes to the right setter for
        the platform, so all this branch picks is the wording + icon.
      -->
      <ContextMenuItem @click="toggleSidebar">
        <IconPlus v-if="!isMobile && !open" />
        <IconMinus v-else-if="!isMobile && sidebarPinned" />
        <IconX v-else />
        {{
          !isMobile && !open
            ? t("layouts.app.sidebar.expand")
            : !isMobile && sidebarPinned
              ? t("layouts.app.sidebar.minimize")
              : t("layouts.app.sidebar.close")
        }}
      </ContextMenuItem>
      <template v-if="!isMobile">
        <ContextMenuItem @click="togglePinned">
          <IconPinOff v-if="sidebarPinned" />
          <IconPin v-else />
          {{
            sidebarPinned
              ? t("layouts.app.sidebar.unpin")
              : t("layouts.app.sidebar.pin")
          }}
        </ContextMenuItem>
      </template>
    </ContextMenuContent>
  </ContextMenu>
</template>
