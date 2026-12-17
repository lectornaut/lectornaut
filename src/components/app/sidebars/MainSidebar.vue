<script lang="ts" setup>
import { useSidebar } from "@/components/ui/sidebar"
import { useMacOSTrafficLightsVisible } from "@/composables/usePlatform"
import { useSidebarAppearance } from "@/composables/useSidebarAppearance"
import {
  IconChevronRight,
  IconGift,
  IconGrid2X2Plus,
  IconPanelLeftSimple,
} from "@/data/icons"
import { getPlatformSpecialKey } from "@/helpers/shortcuts"
import { useAuthStore } from "@/stores/authStore"
import { useThemeStore } from "@/stores/themeStore"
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
const { open, isMobile, setOpenMobile } = useSidebar()
const authStore = useAuthStore()
const { onboarding } = storeToRefs(authStore)
const uiPreferencesStore = useUiPreferencesStore()
const { agentsSidebarVisible, sidebarPinned, sidebarExpanded } =
  storeToRefs(uiPreferencesStore)
const { themeSettings } = storeToRefs(useThemeStore())

// full / labels / icons / hidden from the pin, expand and layout switches.
// shadcn's `open` here means "showing full", not expanded.
const { view, isRail } = useSidebarAppearance()
const showsRail = computed(
  () => !props.preview && !isMobile.value && isRail.value
)
const railLabels = computed(() => showsRail.value && view.value === "labels")

// Labels -> icons rail: hold the labelled layout while the width shrinks
// (the panel's 200ms flex-grow transition) and fade the captions out, so the
// collapse animates like the expand does. Any other change applies at once.
// Reduced motion (app toggle or OS) kills that transition, so skip the hold.
const prefersReducedMotion = usePreferredReducedMotion()
const railLeaving = ref(false)
let railLeaveTimer: ReturnType<typeof setTimeout> | undefined
watch(railLabels, (on) => {
  clearTimeout(railLeaveTimer)
  railLeaving.value =
    !on &&
    showsRail.value &&
    !themeSettings.value.reducedMotion &&
    prefersReducedMotion.value !== "reduce"
  if (railLeaving.value)
    railLeaveTimer = setTimeout(() => (railLeaving.value = false), 200)
})

const macOSTrafficLightsVisible = useMacOSTrafficLightsVisible()
const showCollapsedTrigger = computed(
  () => showsRail.value && !macOSTrafficLightsVisible.value
)

// Navigation owns the edit sheet's state; the context menu below opens it via
// this exposed handle. (Not named `navigation` — that would shadow the
// auto-imported <Navigation /> component in the template.)
const navigationRef = ref<{ openEdit: () => void }>()

// In preview mode (e.g. settings preview) the sidebar must stay fully open and
// non-collapsible; otherwise it slides offcanvas only when hidden, and every
// rail (pinned collapse, or a rail-style expanded sidebar) is shadcn's icon mode.
const collapsibleMode = computed<"none" | "icon" | "offcanvas">(() => {
  if (props.preview) return "none"
  return view.value === "hidden" ? "offcanvas" : "icon"
})

function closeSidebarOnMobile() {
  if (isMobile.value) setOpenMobile(false)
}

// Expanded = icons + text, collapsed = icons only (radio values).
const expandedChoice = computed(() =>
  sidebarExpanded.value ? "expanded" : "collapsed"
)
function setExpandedChoice(value: unknown) {
  sidebarExpanded.value = value === "expanded"
}

function togglePinned() {
  sidebarPinned.value = !sidebarPinned.value
}
</script>

<template>
  <ContextMenu>
    <!-- Preview (hover card): drop the trigger's span from layout so the
         card's max-height reaches <Sidebar> and SidebarContent can scroll. -->
    <ContextMenuTrigger
      :class="{ contents: props.preview }"
      :data-rail="railLabels || railLeaving ? 'labels' : undefined"
      :data-rail-leaving="railLeaving || undefined"
    >
      <Sidebar
        :collapsible="collapsibleMode"
        variant="inset"
        class="@container/sidebar relative min-h-0 w-full pt-0 transition-none group-data-[collapsible=icon]:w-full [[data-rail=labels]_&]:[&_[data-sidebar=menu-item]]:flex [[data-rail=labels]_&]:[&_[data-sidebar=menu-item]]:justify-center"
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
        <!-- pt +1px: the Tabbar row is 34px (32px buttons + the tabs' 1px
             border), so this row's buttons centre on the same line. -->
        <div
          v-if="open || props.preview || showCollapsedTrigger"
          v-motion-fade
          class="flex items-center justify-between gap-2 px-2 pt-[calc(--spacing(2)+1px)] in-data-[rail=labels]:justify-center"
          :class="{
            'pl-[calc(var(--spacing-macos-window-controls)-(--spacing(2)))]':
              !props.preview && macOSTrafficLightsVisible,
            // Full width: line the toggle's icon up with the nav icons' column.
            'pl-3': open && !props.preview && !macOSTrafficLightsVisible,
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
          <ScrollContainer class="no-scrollbar">
            <Navigation ref="navigationRef" :labels-leaving="railLeaving" />
          </ScrollContainer>
        </SidebarContent>
        <SidebarFooter v-if="onboarding">
          <SidebarMenu id="tour-onboarding">
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Complete your onboarding"
                class="bg-ring/10 text-sidebar-foreground hover:bg-ring/15 hover:text-sidebar-foreground active:bg-ring/20 active:text-sidebar-foreground"
                as-child
              >
                <RouterLink to="/welcome">
                  <IconGift class="text-ring" />
                  <span class="truncate"> Complete onboarding </span>
                  <SidebarMenuBadge class="text-muted-foreground">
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
      <template v-if="!isMobile">
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger class="gap-2.5">
            <IconPanelLeftSimple />
            {{ t("settings.appearance.navigationLayout.label") }}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent class="w-46">
            <!-- Stays open on select so the switch is seen flipping. The
                 Switch is display only; the whole row is the control. -->
            <ContextMenuItem @select.prevent="togglePinned">
              {{ t("layouts.app.sidebar.pin") }}
              <Switch
                :model-value="sidebarPinned"
                size="sm"
                tabindex="-1"
                aria-hidden="true"
                class="pointer-events-none ml-auto"
              />
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuLabel>
              {{ t("layouts.app.sidebar.view") }}
            </ContextMenuLabel>
            <ContextMenuRadioGroup
              :model-value="expandedChoice"
              @update:model-value="setExpandedChoice"
            >
              <ContextMenuRadioItem value="expanded">
                {{ t("settings.sidebarRail.iconsAndText") }}
              </ContextMenuRadioItem>
              <ContextMenuRadioItem value="collapsed">
                {{ t("settings.sidebarRail.iconsOnly") }}
              </ContextMenuRadioItem>
            </ContextMenuRadioGroup>
            <ContextMenuSeparator />
            <ContextMenuLabel>
              {{ t("layouts.app.sidebar.layout") }}
            </ContextMenuLabel>
            <ContextMenuRadioGroup v-model="themeSettings.navigationLayout">
              <ContextMenuRadioItem value="horizontal">
                {{ t("settings.appearance.navigationLayout.horizontal") }}
              </ContextMenuRadioItem>
              <ContextMenuRadioItem value="vertical">
                {{ t("settings.appearance.navigationLayout.vertical") }}
              </ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
      </template>
    </ContextMenuContent>
  </ContextMenu>
</template>
