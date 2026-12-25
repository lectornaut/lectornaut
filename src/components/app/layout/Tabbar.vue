<script lang="ts" setup>
import { useSidebar } from "@/components/ui/sidebar"
import { useCopy } from "@/composables/useCopy"
import { useMacOSWindowControls } from "@/composables/useMacOSWindowControls"
import { useMacOSTrafficLightsVisible } from "@/composables/usePlatform"
import { useMenuAwareHoverCard } from "@/composables/useMenuAwareHoverCard"
import { useShortcutKeys } from "@/composables/useShortcutKeys"
import { useSidebarAppearance } from "@/composables/useSidebarAppearance"
import { useTabActions } from "@/composables/useTabRouterSync"
import { useTabs } from "@/composables/useTabs"
import {
  IconCheck,
  IconChevronDown,
  IconCircleX,
  IconCopy,
  IconGalleryHorizontalEnd,
  IconHistory,
  IconPanelBottom,
  IconPanelLeft,
  IconPanelRight,
  IconPenLine,
  IconPin,
  IconPinOff,
  IconPlus,
  IconSquarePen,
  IconSquareX,
  IconTrash,
  IconX,
} from "@/data/icons"
import { getPlatformSpecialKey } from "@/helpers/shortcuts"
import { isDefaultRoute } from "@/helpers/utilities"
import { emitter } from "@/modules/mitt"
import { useTabsStore } from "@/stores/tabsStore"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import { useSortable } from "@vueuse/integrations/useSortable"
import { storeToRefs } from "pinia"

// ----------------------------------------------------------------------------
// Environment / shell context
// ----------------------------------------------------------------------------
const macOSTrafficLightsVisible = useMacOSTrafficLightsVisible()
const { isMobile } = useSidebar()
const sidebarPeekOpen = ref(false)
const sidebarPeek = useMenuAwareHoverCard((v) => (sidebarPeekOpen.value = v))

const el = ref<HTMLElement>()
const windowControlsHeader = useTemplateRef<HTMLElement>("windowControlsHeader")
// Tracks --sidebar-panel-width, which settles a frame after the panel does.
const sidebarCluster = useTemplateRef<HTMLElement>("sidebarCluster")
useMacOSWindowControls(windowControlsHeader)
const { t } = useI18n()

// ----------------------------------------------------------------------------
// Layout store: tab state + panel flags + tab actions
// ----------------------------------------------------------------------------
const tabsStore = useTabsStore()
const {
  tabs,
  activeTabId,
  activeTab,
  recentlyClosed,
  isLoading: pending,
} = storeToRefs(tabsStore)
const { normalizeTabOrder, renameTab, clearRecentlyClosed } = tabsStore

// Derived views over the tabs store (guards, indicator merge, drag boundary).
const {
  hasClosableTabs,
  canCloseActiveTab,
  canRenameActiveTab,
  hasClosableOtherTabs,
  resolveTabIndicator,
  canDropWithinTabBoundary,
} = useTabs()

// Panel/sidebar collapse flags live in the per-user UI-preferences store.
const uiPreferencesStore = useUiPreferencesStore()
const { leftPanelCollapsed, rightPanelCollapsed, bottomPanelCollapsed } =
  storeToRefs(uiPreferencesStore)
// Hidden sidebar → its trigger + hover peek live here; on a rail the tab bar
// clears the macOS traffic lights by the rail's width (--sidebar-width-icon),
// never under p-2: flush to the panel edge, its overflow clips the focus ring.
const { view: sidebarView } = useSidebarAppearance()
// One toggle for every layout (no v-if swap, so it never remounts or replays
// an entrance): hidden, hovering it peeks the sidebar instead of a tooltip.
const canPeek = computed(
  () => !isMobile.value && sidebarView.value === "hidden"
)
watch(canPeek, () => (sidebarPeekOpen.value = false))

// Display strings for the keyboard shortcuts surfaced in menus/tooltips.
const leftPanelKeys = useShortcutKeys("Sidebar.Left.Toggle")
const rightPanelKeys = useShortcutKeys("Sidebar.Right.Toggle")
const bottomPanelKeys = useShortcutKeys("Panel.Bottom.Toggle")
const newTabKeys = useShortcutKeys("Tabs.Add")
const closeTabKeys = useShortcutKeys("Tabs.Close")
const closeAllTabsKeys = useShortcutKeys("Tabs.Close.All")
const closeOtherTabsKeys = useShortcutKeys("Tabs.Close.Others")
const duplicateTabKeys = useShortcutKeys("Tabs.Duplicate")
const renameTabKeys = useShortcutKeys("Tabs.Rename")
const reopenLastTabKeys = useShortcutKeys("Tabs.ReopenLast")

// On mobile the side panels can't coexist with the tab strip, so collapse
// both when entering mobile and restore them when leaving it.
watch(isMobile, (val) => {
  if (val) {
    emitter.emit("Sidebar.Left.Collapse")
    emitter.emit("Sidebar.Right.Collapse")
  } else {
    emitter.emit("Sidebar.Left.Expand")
    emitter.emit("Sidebar.Right.Expand")
  }
})

// ----------------------------------------------------------------------------
// Inline rename / copy-url local UI state
// ----------------------------------------------------------------------------
const renamingTabId = ref<string | null>(null)
const renamingName = ref("")
const copiedTabId = ref<string | null>(null)
const { copy, copied } = useCopy()

// ----------------------------------------------------------------------------
// Drag-and-drop reordering (boundary math lives in useTabs; pinned tabs stay
// grouped at the front)
// ----------------------------------------------------------------------------
useSortable(el, tabs, {
  animation: 150,
  draggable: ".tab-item",
  handle: ".hover-trigger",
  onMove: (evt) => canDropWithinTabBoundary(evt),
  // Pressed, the active tab already draws standalone (.sortable-chosen), so
  // the surface's cut closes on press, not only once the drag starts.
  onChoose: (evt) => {
    activeTabHeld.value = evt.item.hasAttribute("data-active")
    measureActiveTabJoin()
  },
  onUnchoose: () => {
    activeTabHeld.value = false
    nextTick(measureActiveTabJoin)
  },
  // A tab in flight joins nothing: drop the fold and close the surface's cut.
  onStart: () => {
    dragging.value = true
    measureActiveTabJoin()
  },
  onEnd: () => {
    dragging.value = false
    normalizeTabOrder()
    nextTick(measureActiveTabJoin)
  },
})

// ----------------------------------------------------------------------------
// Local tab predicates + copy-URL UI (derived guards live in useTabs)
// ----------------------------------------------------------------------------
function isPinnedTab(tab?: { pinned?: boolean } | null) {
  return Boolean(tab?.pinned)
}

function canCloseTab(tab?: { pinned?: boolean } | null) {
  return tab ? !tab.pinned : false
}

function resolveTabUrl(fullPath: string) {
  if (typeof window === "undefined") return fullPath
  return new URL(fullPath, window.location.origin).href
}

async function handleCopyTabUrl(tab: { id: string; fullPath: string }) {
  copiedTabId.value = tab.id
  try {
    await copy(resolveTabUrl(tab.fullPath))
  } catch {
    copiedTabId.value = null
  }
}

function handleRenameTab(id: string | undefined) {
  if (!id) return
  const tab = tabs.value.find((entry) => entry.id === id)
  if (!tab || isDefaultRoute(tab)) return

  renamingTabId.value = id
  renamingName.value = tab.name

  nextTick(() => {
    const input = el.value?.querySelector("input")
    input?.focus()
    input?.select()
  })
}

function saveRename() {
  if (!renamingTabId.value) return
  renameTab(renamingTabId.value, renamingName.value)
  cancelRename()
}

function cancelRename() {
  renamingTabId.value = null
  renamingName.value = ""
}

function handleRenameKeydown(event: KeyboardEvent) {
  if (event.key === "Enter") saveRename()
  else if (event.key === "Escape") cancelRename()
}

// ----------------------------------------------------------------------------
// Navigation entry points and the Tabs.* mitt bridge (route ⇄ store sync is
// app-level, in App.vue). Inline rename stays in this component (above); the
// composable triggers it through the `beginRename` callback.
// ----------------------------------------------------------------------------
const {
  onTabClick,
  openNewTab,
  handleCloseTab,
  handleDuplicateTab,
  handleToggleTabPinned,
} = useTabActions({ beginRename: handleRenameTab })

// ----------------------------------------------------------------------------
// Folder-tab join: the active tab fuses into the main content surface while
// it sits anywhere over it. Over a side panel (a different colour) or a gap
// between panels it stays a standalone tab instead of bridging into the
// wrong thing.
// Per side, the gap between the tab and the surface's edge is shared out:
// the tab's flare takes up to its own radius (none when flush), and the
// surface's top corner shrinks to whatever is left, so the curve is
// continuous from flush through near-edge to fully inset.
// ----------------------------------------------------------------------------
type Side = "left" | "right"
const CORNER_PROP = {
  left: "borderTopLeftRadius",
  right: "borderTopRightRadius",
} as const

const tabSurface = shallowRef<HTMLElement | null>(null)
const activeTabJoined = ref(false)
const activeTabFlare = ref({ left: 0, right: 0 })
let surfaceRadius: number | undefined
let reshapedCorners: Array<[HTMLElement, Side]> = []
const dragging = ref(false)
const activeTabHeld = ref(false)

function restoreSurfaceCorners() {
  for (const [node, side] of reshapedCorners) node.style[CORNER_PROP[side]] = ""
  reshapedCorners = []
  tabSurface.value?.removeAttribute("data-tab-joined")
  tabSurface.value?.style.removeProperty("--tab-cut-start")
  tabSurface.value?.style.removeProperty("--tab-cut-end")
}

// The surface and every rounded, clipping wrapper sharing that top corner
// (they stop sharing it once a side panel opens).
function reshapeSurfaceCorner(surface: HTMLElement, side: Side, px: number) {
  const s = surface.getBoundingClientRect()
  for (
    let node: HTMLElement | null = surface;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const r = node.getBoundingClientRect()
    if (Math.abs(r[side] - s[side]) >= 1 || Math.abs(r.top - s.top) >= 1) break
    node.style[CORNER_PROP[side]] = `${px}px`
    reshapedCorners.push([node, side])
  }
}

// Tabs shrink to a floor; past that the strip scrolls. Only then does it clip
// (data-overflowing), so with room to spare the active tab's flares can reach
// past the strip's ends. Summed from the tabs: scrollWidth counts the flares.
const STRIP_FADE = 24

function measureTabStrip() {
  const strip = el.value
  if (!strip) return null
  const items = [...strip.querySelectorAll<HTMLElement>(".tab-item")]
  const gap = parseFloat(getComputedStyle(strip).columnGap) || 0
  const content = items.reduce(
    (sum, item) => sum + item.getBoundingClientRect().width,
    gap * Math.max(items.length - 1, 0)
  )
  const bounds = strip.getBoundingClientRect()
  const overflowing = content > bounds.width + 1
  strip.toggleAttribute("data-overflowing", overflowing)
  if (!overflowing) return null
  return {
    bounds,
    hidden: {
      left: strip.scrollLeft,
      right: Math.max(content - bounds.width - strip.scrollLeft, 0),
    },
  }
}

// Fade the ends that hide tabs, stopping short of the active tab (`room`).
function fadeTabStrip(
  strip: ReturnType<typeof measureTabStrip>,
  room = { left: STRIP_FADE, right: STRIP_FADE }
) {
  for (const side of ["left", "right"] as const) {
    const fade = strip
      ? Math.min(STRIP_FADE, strip.hidden[side], room[side])
      : 0
    el.value?.style.setProperty(`--fade-${side}`, `${fade}px`)
  }
}

function revealActiveTab() {
  measureActiveTabJoin()
  const strip = el.value
  const tab = strip?.querySelector<HTMLElement>(".tab-item[data-active]")
  if (!strip?.hasAttribute("data-overflowing") || !tab) return
  const s = strip.getBoundingClientRect()
  const t = tab.getBoundingClientRect()
  if (t.left < s.left) strip.scrollLeft += t.left - s.left
  else if (t.right > s.right) strip.scrollLeft += t.right - s.right
  measureActiveTabJoin()
}

function measureActiveTabJoin() {
  restoreSurfaceCorners()
  const strip = measureTabStrip()
  fadeTabStrip(strip)
  const tab = el.value?.querySelector<HTMLElement>(".tab-item[data-active]")
  const surface = tabSurface.value
  // Held, dragged or being renamed, the tab is a shape of its own.
  const standalone =
    dragging.value ||
    activeTabHeld.value ||
    renamingTabId.value === activeTabId.value
  if (!tab || !surface || standalone) {
    activeTabJoined.value = false
    return
  }
  // The shell's border width as rendered: Chrome snaps a 1px border to whole
  // device pixels (0.913px at a 2.19 ratio). Every offset that must land on
  // another border's row or column uses --edge, or lines step off by a pixel.
  document.documentElement.style.setProperty(
    "--edge",
    `${parseFloat(getComputedStyle(surface).borderTopWidth) || 1}px`
  )
  const t = tab.getBoundingClientRect()
  const s = surface.getBoundingClientRect()
  surfaceRadius ??= parseFloat(getComputedStyle(surface).borderTopLeftRadius)
  const tabRadius = parseFloat(getComputedStyle(tab).borderTopLeftRadius) || 0
  const gaps = { left: t.left - s.left, right: s.right - t.right }
  // -1 absorbs subpixel rounding on a flush edge. A collapsed main panel
  // (bottom panel maximised) still has its border's height; anything shorter
  // than its own two corners isn't a surface to join.
  // Scrolled partly out of the strip, the tab is cut off: nothing to join.
  const room = {
    left: strip ? t.left - strip.bounds.left : Infinity,
    right: strip ? strip.bounds.right - t.right : Infinity,
  }
  activeTabJoined.value =
    s.height > surfaceRadius * 2 &&
    gaps.left > -1 &&
    gaps.right > -1 &&
    room.left > -1 &&
    room.right > -1
  if (!activeTabJoined.value) return

  const flare = { left: 0, right: 0 }
  for (const side of ["left", "right"] as const) {
    const gap = Math.max(gaps[side], 0)
    // Too tight for both full radii: split the gap in their ratio so flare
    // and corner shrink together into one even S-curve, instead of a full
    // flare leaving the corner a pinched few-px knuckle.
    flare[side] =
      gap < 1
        ? 0
        : Math.min(
            tabRadius,
            (gap * tabRadius) / (tabRadius + surfaceRadius),
            // A clipping strip cuts whatever reaches past its ends.
            Math.max(room[side], 0)
          )
    const corner = gap - flare[side]
    if (corner < surfaceRadius) reshapeSurfaceCorner(surface, side, corner)
  }
  activeTabFlare.value = flare
  fadeTabStrip(strip, {
    left: Math.max(room.left - flare.left, 0),
    right: Math.max(room.right - flare.right, 0),
  })
  // Where the surface's top border opens for the tab, flares included.
  surface.toggleAttribute("data-tab-joined", true)
  surface.style.setProperty(
    "--tab-cut-start",
    `${t.left - s.left - flare.left}px`
  )
  surface.style.setProperty(
    "--tab-cut-end",
    `${t.right - s.left + flare.right}px`
  )
}
onBeforeUnmount(restoreSurfaceCorners)

// The cluster reaches the content surface's left edge when that is further
// right than the sidebar (open left panel, the full sidebar's 1px handle), so
// its justify-between puts back/forward right beside the first tab and the
// active tab sits flush on the surface. Measured from the cluster's LEFT edge
// (fixed by the header inset): its right edge moves with this very width.
const { left: clusterLeft, update: updateClusterBounds } =
  useElementBounding(sidebarCluster)
const { left: surfaceLeft, update: updateSurfaceBounds } =
  useElementBounding(tabSurface)
const clusterReach = computed(() =>
  isMobile.value || !tabSurface.value
    ? 0
    : Math.max(0, surfaceLeft.value - clusterLeft.value - 8)
)
watch(clusterReach, () => nextTick(measureActiveTabJoin))

// Entering/leaving fullscreen shows or hides the traffic lights, which snaps
// the header inset (--tabbar-pl). That moves the cluster and tabs without
// resizing anything, so no observer sees it: re-read positions and re-join.
watch(macOSTrafficLightsVisible, () =>
  nextTick(() => {
    updateClusterBounds()
    updateSurfaceBounds()
    measureActiveTabJoin()
  })
)

onMounted(() => {
  tabSurface.value = document.querySelector("[data-tab-surface]")
  revealActiveTab()
})
// A narrower strip can push the active tab out of view; scrolling moves it.
useResizeObserver(el, revealActiveTab)
useEventListener(el, "scroll", measureActiveTabJoin, { passive: true })
// Panel open/close/drag resizes the surface; sidebar/tab changes resize the
// header or strip. The watch covers tab moves that resize nothing.
// sidebarCluster: the sidebar settling moves the tabs without resizing them.
useResizeObserver(
  [el, windowControlsHeader, tabSurface, sidebarCluster],
  measureActiveTabJoin
)
watch(
  [
    activeTabId,
    renamingTabId,
    pending,
    () => tabs.value.map((tab) => `${tab.id}:${tab.pinned}`).join(),
  ],
  () => nextTick(revealActiveTab)
)

// Reset the per-tab "copied" check mark when the clipboard flag clears.
watch(copied, (isCopied) => {
  if (!isCopied) copiedTabId.value = null
})
</script>

<template>
  <ContextMenu>
    <ContextMenuTrigger as-child>
      <div
        class="min-h-titlebar-height ml-titlebar-left max-w-titlebar-width pt-safe-top relative z-40"
      >
        <!-- min-h: a tab's height (h-8 plus its two border rows) plus the
             padding, so the bar, and the shell under it, sit at the same height
             with no tabs at all, when the 32px buttons are the tallest thing. -->
        <div
          ref="windowControlsHeader"
          data-tauri-drag-region="deep"
          class="flex min-h-[calc(var(--spacing)*12+var(--edge,1px)*2)] min-w-0 items-center gap-2 p-2 pl-(--tabbar-pl)"
          :class="
            // One left inset for every sidebar layout, so the toggle never
            // moves (centred on the icon rail's column); only the macOS
            // traffic lights push it right.
            macOSTrafficLightsVisible
              ? '[--tabbar-pl:var(--spacing-macos-window-controls)]'
              : '[--tabbar-pl:--spacing(4)]'
          "
        >
          <div
            ref="sidebarCluster"
            class="flex shrink-0 gap-2"
            :style="{
              // Spans the sidebar (less the inset and its own p-2), or on to
              // the content surface (clusterReach); back/forward sit at its end.
              minWidth: `max(calc(var(--sidebar-panel-width, 0px) - var(--tabbar-pl) - var(--spacing) * 2), ${clusterReach}px)`,
            }"
          >
            <span class="inline-flex items-center">
              <BackForth />
            </span>
            <HoverCard
              :open="canPeek && sidebarPeekOpen"
              :open-delay="500"
              :close-delay="0"
              @update:open="sidebarPeek.onUpdateOpen"
            >
              <TooltipProvider>
                <Tooltip :disabled="canPeek">
                  <HoverCardTrigger as-child>
                    <TooltipTrigger as-child>
                      <AppSidebarTrigger />
                    </TooltipTrigger>
                  </HoverCardTrigger>
                  <TooltipContent class="flex items-center gap-2 pr-2">
                    {{ t("components.ui.toggleSidebar") }}
                    <KbdGroup>
                      <Kbd>{{ getPlatformSpecialKey() }}</Kbd>
                      <Kbd>B</Kbd>
                    </KbdGroup>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <HoverCardContent
                side="bottom"
                align="start"
                :side-offset="8"
                v-bind="sidebarPeek.contentAttrs"
                class="flex max-h-[calc(var(--reka-hover-card-content-available-height)-3.5rem)] flex-col overflow-clip p-0"
              >
                <MainSidebar preview />
              </HoverCardContent>
            </HoverCard>
          </div>

          <nav
            ref="el"
            class="tab-strip relative flex min-w-0 gap-2 empty:hidden"
          >
            <template v-if="pending">
              <Skeleton v-for="n in 3" :key="n" class="bg-accent h-8 w-60" />
            </template>
            <template v-else>
              <div
                v-for="(tab, index) in tabs"
                :key="tab.id"
                class="tab-item relative border border-transparent bg-clip-padding"
                :data-pinned="isPinnedTab(tab)"
                :data-active="tab.id === activeTabId || undefined"
                :class="[
                  // Divider only between two inactive neighbours, like the
                  // reference: the active tab's own surface separates it.
                  index > 0 &&
                    tab.id !== activeTabId &&
                    tabs[index - 1]?.id !== activeTabId &&
                    'before:bg-border before:absolute before:inset-y-2 before:-left-1 before:w-px before:rounded-full',
                  renamingTabId === tab.id
                    ? 'w-60 shrink'
                    : isPinnedTab(tab)
                      ? 'w-8 shrink-0'
                      : 'w-60 shrink',
                  // The floor a tab shrinks to before the strip scrolls. The
                  // active one never outgrows the strip itself.
                  renamingTabId === tab.id ||
                  (!isPinnedTab(tab) && tab.id === activeTabId)
                    ? 'min-w-[min(--spacing(40),100%)]'
                    : !isPinnedTab(tab) && 'min-w-24',
                  {
                    'bg-background rounded-xl':
                      tab.id === activeTabId && renamingTabId !== tab.id,
                    // Folder tab: the surface runs down through the bar's
                    // bottom padding to meet the panel, with outset corners.
                    'tab-active rounded-b-none border-b-0':
                      tab.id === activeTabId &&
                      renamingTabId !== tab.id &&
                      activeTabJoined,
                  },
                ]"
                :style="
                  tab.id === activeTabId && activeTabJoined
                    ? {
                        '--flare-left': `${activeTabFlare.left}px`,
                        '--flare-right': `${activeTabFlare.right}px`,
                      }
                    : undefined
                "
              >
                <!-- The tab's share of the shell outline (see .tab-outline). -->
                <span
                  v-if="tab.id === activeTabId && renamingTabId !== tab.id"
                  aria-hidden="true"
                  class="tab-outline"
                />
                <template
                  v-if="
                    tab.id === activeTabId &&
                    renamingTabId !== tab.id &&
                    activeTabJoined
                  "
                >
                  <span aria-hidden="true" class="tab-arc tab-arc-left" />
                  <span aria-hidden="true" class="tab-arc tab-arc-right" />
                </template>
                <InputGroup v-if="renamingTabId === tab.id" class="h-8">
                  <InputGroupAddon>
                    <IconPenLine />
                  </InputGroupAddon>
                  <InputGroupInput
                    v-model="renamingName"
                    :placeholder="tab.name"
                    class="h-fit"
                    @keydown="handleRenameKeydown"
                  />
                  <InputGroupAddon align="inline-end">
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger as-child>
                          <InputGroupButton
                            :aria-label="t('common.save')"
                            variant="secondary"
                            size="icon-xs"
                            @click.prevent="saveRename"
                          >
                            <IconCheck />
                          </InputGroupButton>
                        </TooltipTrigger>
                        <TooltipContent>{{ t("common.save") }}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </InputGroupAddon>
                </InputGroup>
                <!-- Dragging forces it shut; undefined hands control back. -->
                <HoverCard
                  v-else
                  :open="dragging ? false : undefined"
                  :open-delay="2000"
                  :close-delay="0"
                >
                  <HoverCardTrigger class="hover-trigger">
                    <ContextMenu>
                      <ContextMenuTrigger as-child class="context-trigger">
                        <Button
                          variant="ghost"
                          class="group w-[-webkit-fill-available] min-w-0 rounded-xl"
                          :class="[
                            tab.id === activeTabId
                              ? // The wrapper paints the active tab; cancel every ghost
                                // fill (incl. its dark: and menu-open variants).
                                'text-foreground aria-expanded:text-foreground bg-transparent hover:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent'
                              : 'text-muted-foreground hover:bg-background/50 hover:text-foreground aria-expanded:bg-background/50 dark:hover:bg-background/50',
                            isPinnedTab(tab) ? 'justify-center px-0!' : 'pr-1!',
                          ]"
                          size="sm"
                          as-child
                        >
                          <!-- Not a native link drag: WebKit's link drag carries
                               a URL file, which reads as a file drag to the
                               macOS file-capture monitor. Sortable drags the tab. -->
                          <RouterLink
                            :to="tab.fullPath"
                            draggable="false"
                            @click="onTabClick(tab)"
                            @dblclick="
                              !isDefaultRoute(tab)
                                ? handleRenameTab(tab.id)
                                : null
                            "
                          >
                            <TabIcon
                              :full-path="tab.fullPath"
                              :indicator="resolveTabIndicator(tab)"
                            />
                            <span
                              v-if="!isPinnedTab(tab)"
                              class="min-w-0 flex-1 overflow-hidden mask-[linear-gradient(to_right,#000_calc(100%-1.25rem),transparent)] text-left whitespace-nowrap"
                            >
                              {{ tab.name }}
                            </span>
                            <span v-else class="sr-only">
                              {{ tab.name }}
                            </span>
                            <TooltipProvider v-if="canCloseTab(tab)">
                              <Tooltip>
                                <TooltipTrigger as-child>
                                  <InputGroupButton
                                    :aria-label="t('common.close')"
                                    variant="ghost"
                                    size="icon-xs"
                                    class="invisible group-hover:visible"
                                    @click.stop.prevent="handleCloseTab(tab.id)"
                                  >
                                    <IconX />
                                  </InputGroupButton>
                                </TooltipTrigger>
                                <TooltipContent
                                  class="flex items-center gap-2 pr-2"
                                >
                                  {{ t("common.close") }}
                                  <KbdGroup>
                                    <Kbd>{{ getPlatformSpecialKey() }}</Kbd>
                                    <Kbd>W</Kbd>
                                  </KbdGroup>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </RouterLink>
                        </Button>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuGroup>
                          <ContextMenuItem @click="openNewTab">
                            <IconPlus />
                            {{ t("tabs.newTab") }}
                            <ContextMenuShortcut v-if="newTabKeys?.length">
                              {{ newTabKeys.join("") }}
                            </ContextMenuShortcut>
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            :disabled="!canCloseTab(tab)"
                            @click="handleCloseTab(tab.id)"
                          >
                            <IconX />
                            {{ t("common.close") }}
                            <ContextMenuShortcut v-if="closeTabKeys?.length">
                              {{ closeTabKeys.join("") }}
                            </ContextMenuShortcut>
                          </ContextMenuItem>
                          <ContextMenuItem
                            :disabled="!hasClosableTabs"
                            @click="emitter.emit('Tabs.Close.All')"
                          >
                            <IconCircleX />
                            {{ t("tabs.closeAll") }}
                            <ContextMenuShortcut
                              v-if="closeAllTabsKeys?.length"
                            >
                              {{ closeAllTabsKeys.join("") }}
                            </ContextMenuShortcut>
                          </ContextMenuItem>
                          <ContextMenuItem
                            :disabled="!hasClosableOtherTabs(tab.id)"
                            @click="emitter.emit('Tabs.Close.Others', tab.id)"
                          >
                            <IconSquareX />
                            {{ t("tabs.closeOthers") }}
                            <ContextMenuShortcut
                              v-if="closeOtherTabsKeys?.length"
                            >
                              {{ closeOtherTabsKeys.join("") }}
                            </ContextMenuShortcut>
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            @click="handleToggleTabPinned(tab.id)"
                          >
                            <Component
                              :is="isPinnedTab(tab) ? IconPinOff : IconPin"
                            />
                            {{
                              isPinnedTab(tab)
                                ? t("actions.unpin")
                                : t("actions.pin")
                            }}
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            :disabled="isDefaultRoute(tab)"
                            @click="handleRenameTab(tab.id)"
                          >
                            <IconSquarePen />
                            {{ t("tabs.rename") }}
                            <ContextMenuShortcut v-if="renameTabKeys?.length">
                              {{ renameTabKeys.join("") }}
                            </ContextMenuShortcut>
                          </ContextMenuItem>
                          <ContextMenuItem
                            :disabled="isDefaultRoute(tab)"
                            @click="handleDuplicateTab(tab.id)"
                          >
                            <IconCopy />
                            {{ t("tabs.duplicate") }}
                            <ContextMenuShortcut
                              v-if="duplicateTabKeys?.length"
                            >
                              {{ duplicateTabKeys.join("") }}
                            </ContextMenuShortcut>
                          </ContextMenuItem>
                        </ContextMenuGroup>
                      </ContextMenuContent>
                    </ContextMenu>
                  </HoverCardTrigger>
                  <HoverCardContent
                    v-if="!dragging"
                    :side-offset="12"
                    class="flex w-60 flex-col gap-2 p-2"
                  >
                    <div class="flex items-center gap-2">
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger as-child>
                            <InputGroupButton
                              :aria-label="t('actions.copyURL')"
                              variant="ghost"
                              size="icon-xs"
                              @click="handleCopyTabUrl(tab)"
                            >
                              <IconCopy
                                v-if="!(copied && copiedTabId === tab.id)"
                              />
                              <IconCheck v-else />
                            </InputGroupButton>
                          </TooltipTrigger>
                          <TooltipContent>{{
                            t("actions.copyURL")
                          }}</TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                      <span
                        class="text-muted-foreground mr-auto min-w-0 truncate font-mono text-xs font-medium"
                      >
                        {{ tab.fullPath }}
                      </span>
                      <KbdGroup>
                        <Kbd>{{ getPlatformSpecialKey() }}</Kbd>
                        <Kbd>{{ index + 1 }}</Kbd>
                      </KbdGroup>
                    </div>
                    <div
                      class="bg-secondary rounded-surface aspect-video border"
                    ></div>
                  </HoverCardContent>
                </HoverCard>
              </div>
            </template>
          </nav>
          <div class="flex shrink-0 grow justify-between gap-2">
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    :aria-label="t('tabs.newTab')"
                    variant="secondary"
                    size="icon-sm"
                    @click="openNewTab"
                  >
                    <IconPlus />
                  </Button>
                </TooltipTrigger>
                <TooltipContent> {{ t("tabs.newTab") }} </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <div class="flex justify-center gap-2">
              <UpdateButton />
              <CommandKTrigger />
              <Notifications />
              <TooltipProvider>
                <Tooltip>
                  <DropdownMenu>
                    <TooltipTrigger as-child>
                      <DropdownMenuTrigger as-child>
                        <Button
                          :aria-label="t('tabs.options')"
                          variant="ghost"
                          size="icon-sm"
                        >
                          <IconChevronDown />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent> {{ t("tabs.options") }} </TooltipContent>
                    <DropdownMenuContent align="end">
                      <DropdownMenuGroup>
                        <DropdownMenuItem @click="openNewTab">
                          <IconPlus />
                          {{ t("tabs.newTab") }}
                          <DropdownMenuShortcut v-if="newTabKeys?.length">
                            {{ newTabKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          :disabled="!canCloseActiveTab"
                          @click="handleCloseTab(activeTabId)"
                        >
                          <IconX />
                          {{ t("common.close") }}
                          <DropdownMenuShortcut v-if="closeTabKeys?.length">
                            {{ closeTabKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          :disabled="!hasClosableTabs"
                          @click="emitter.emit('Tabs.Close.All')"
                        >
                          <IconCircleX />
                          {{ t("tabs.closeAll") }}
                          <DropdownMenuShortcut v-if="closeAllTabsKeys?.length">
                            {{ closeAllTabsKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          :disabled="
                            !activeTabId || !hasClosableOtherTabs(activeTabId)
                          "
                          @click="
                            emitter.emit('Tabs.Close.Others', activeTabId)
                          "
                        >
                          <IconSquareX />
                          {{ t("tabs.closeOthers") }}
                          <DropdownMenuShortcut
                            v-if="closeOtherTabsKeys?.length"
                          >
                            {{ closeOtherTabsKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          :disabled="!activeTabId"
                          data-hotkey="p"
                          @click="handleToggleTabPinned(activeTabId)"
                        >
                          <Component
                            :is="isPinnedTab(activeTab) ? IconPinOff : IconPin"
                          />
                          {{
                            isPinnedTab(activeTab)
                              ? t("actions.unpin")
                              : t("actions.pin")
                          }}
                          <DropdownMenuShortcut>P</DropdownMenuShortcut>
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          :disabled="!canRenameActiveTab"
                          @click="handleRenameTab(activeTabId)"
                        >
                          <IconSquarePen />
                          {{ t("tabs.rename") }}
                          <DropdownMenuShortcut v-if="renameTabKeys?.length">
                            {{ renameTabKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          :disabled="!canRenameActiveTab"
                          @click="handleDuplicateTab(activeTabId)"
                        >
                          <IconCopy />
                          {{ t("tabs.duplicate") }}
                          <DropdownMenuShortcut v-if="duplicateTabKeys?.length">
                            {{ duplicateTabKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuSub>
                          <DropdownMenuItem as-child>
                            <DropdownMenuSubTrigger>
                              <IconGalleryHorizontalEnd />
                              {{ t("tabs.activeTabs") }}
                            </DropdownMenuSubTrigger>
                          </DropdownMenuItem>
                          <DropdownMenuSubContent>
                            <DropdownMenuLabel v-if="tabs.length === 0">
                              {{ t("tabs.activeTabsEmpty") }}
                            </DropdownMenuLabel>
                            <DropdownMenuItem
                              v-for="tab in tabs"
                              :key="tab.id"
                              @click="emitter.emit('Tabs.Select', tab.id)"
                            >
                              <TabIcon
                                :full-path="tab.fullPath"
                                :indicator="resolveTabIndicator(tab)"
                              />
                              <span class="min-w-0 truncate">
                                {{ tab.name }}
                              </span>
                              <DropdownMenuShortcut
                                v-if="isPinnedTab(tab)"
                                class="tracking-normal"
                              >
                                <IconPin />
                              </DropdownMenuShortcut>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              :disabled="!hasClosableTabs"
                              @click="emitter.emit('Tabs.Close.All')"
                            >
                              <IconTrash />
                              {{ t("tabs.closeAllTabs") }}
                            </DropdownMenuItem>
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSub>
                          <DropdownMenuItem as-child>
                            <DropdownMenuSubTrigger>
                              <IconHistory />
                              {{ t("tabs.recentClosedTabs") }}
                            </DropdownMenuSubTrigger>
                          </DropdownMenuItem>
                          <DropdownMenuSubContent>
                            <DropdownMenuLabel
                              v-if="recentlyClosed.length === 0"
                            >
                              {{ t("tabs.recentlyClosedEmpty") }}
                            </DropdownMenuLabel>
                            <DropdownMenuItem
                              v-for="tab in recentlyClosed"
                              :key="tab.id + tab.fullPath"
                              @click="emitter.emit('Tabs.Reopen', tab)"
                            >
                              <TabIcon :full-path="tab.fullPath" />
                              {{ tab.name }}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              :disabled="recentlyClosed.length === 0"
                              @click="clearRecentlyClosed"
                            >
                              <IconTrash />
                              {{ t("tabs.clearRecent") }}
                            </DropdownMenuItem>
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuCheckboxItem
                          :model-value="!leftPanelCollapsed"
                          @update:model-value="
                            emitter.emit('Sidebar.Left.Toggle')
                          "
                          @select.prevent
                        >
                          <IconPanelLeft
                            :weight="leftPanelCollapsed ? 'regular' : 'duotone'"
                          />
                          {{ t("layouts.app.statusBar.leftPanel") }}
                          <DropdownMenuShortcut v-if="leftPanelKeys?.length">
                            {{ leftPanelKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuCheckboxItem
                          :model-value="!rightPanelCollapsed"
                          @update:model-value="
                            emitter.emit('Sidebar.Right.Toggle')
                          "
                          @select.prevent
                        >
                          <IconPanelRight
                            :weight="
                              rightPanelCollapsed ? 'regular' : 'duotone'
                            "
                          />
                          {{ t("layouts.app.statusBar.rightPanel") }}
                          <DropdownMenuShortcut v-if="rightPanelKeys?.length">
                            {{ rightPanelKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuCheckboxItem
                          :model-value="!bottomPanelCollapsed"
                          @update:model-value="
                            emitter.emit('Panel.Bottom.Toggle')
                          "
                          @select.prevent
                        >
                          <IconPanelBottom
                            :weight="
                              bottomPanelCollapsed ? 'regular' : 'duotone'
                            "
                          />
                          {{ t("layouts.app.statusBar.bottomPanel") }}
                          <DropdownMenuShortcut v-if="bottomPanelKeys?.length">
                            {{ bottomPanelKeys.join("") }}
                          </DropdownMenuShortcut>
                        </DropdownMenuCheckboxItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </Tooltip>
              </TooltipProvider>
            </div>
          </div>
        </div>
      </div>
    </ContextMenuTrigger>
    <ContextMenuContent>
      <ContextMenuGroup>
        <ContextMenuItem @click="openNewTab">
          <IconPlus />
          {{ t("tabs.newTab") }}
          <ContextMenuShortcut v-if="newTabKeys?.length">
            {{ newTabKeys.join("") }}
          </ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuGroup>
      <ContextMenuSeparator />
      <ContextMenuGroup>
        <ContextMenuItem
          :disabled="recentlyClosed.length === 0"
          @click="emitter.emit('Tabs.ReopenLast')"
        >
          <IconHistory />
          {{ t("tabs.reopenLast") }}
          <ContextMenuShortcut v-if="reopenLastTabKeys?.length">
            {{ reopenLastTabKeys.join("") }}
          </ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuGroup>
    </ContextMenuContent>
  </ContextMenu>
</template>

<style scoped>
/*
  Shell outline, built like the bordered panels' edges: every tab carries a
  transparent border its background is clipped out of (bg-clip-padding), so
  the outline drawn into that band blends over the window, not over the tab's
  fill, and reads the same tone as every other panel edge. No pixel of the
  translucent line is drawn twice (an overlap reads as a dot).
  - .tab-outline: top and sides over the border band. Standalone it is a full
    rounded border; joined it drops the bottom and each side stops exactly
    where its arc begins.
  - .tab-arc: the concave corner's line, a quarter-round border (radius = the
    box) whose ends land on the panel's top row and the tab's side column.
  - ::before/::after: the surface fill inside the joined shape around each
    arc, including the stretches of the tab's side band and the panel's top
    band that the arc leaves open.
  Joined, the tab runs down through the bar's padding and one --edge further,
  covering the panel's (notched) top border band so the two fills meet.
  Flare sizes (--flare-left/right) come from the measured gap to the
  surface's edge; 0 = flush, the side runs straight down and the arc is gone.
  --edge (set by the Tabbar on :root) is the border width as rendered.
*/
.tab-strip {
  --join: calc(var(--spacing) * 2 + var(--edge, 1px));
}
/* Scrolling clips both axes, so the box grows over the bar's own padding (and
   margins cancel it): room for focus rings above, the active tab's run-down
   into the panel below. */
.tab-strip[data-overflowing] {
  margin-block: calc(var(--spacing) * -2) calc(-1 * var(--join));
  padding-block: calc(var(--spacing) * 2) var(--join);
  overflow: auto hidden;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  mask-image: linear-gradient(
    to right,
    transparent,
    #000 var(--fade-left, 0px),
    #000 calc(100% - var(--fade-right, 0px)),
    transparent
  );
}
.tab-strip::-webkit-scrollbar {
  display: none;
}

.tab-active {
  margin-bottom: calc(-1 * var(--join));
  /* + --edge: the joined tab drops its bottom border (border-b-0); the extra
     padding puts that row back so the tab takes the same layout height as a
     standalone one. Without it the whole bar, and the shell under it, moved
     up a pixel whenever the active tab joined. */
  padding-bottom: calc(var(--join) + var(--edge, 1px));
}

.tab-outline {
  position: absolute;
  inset: calc(-1 * var(--edge, 1px));
  border: 1px solid var(--shell-edge);
  border-radius: inherit;
  pointer-events: none;
}
.tab-active > .tab-outline {
  bottom: 0;
  border-bottom: 0;
  /* min(r, edge): the arc's own top row, so the two never overlap. */
  clip-path: polygon(
    0 0,
    100% 0,
    100% calc(100% - var(--flare-right) - min(var(--flare-right), var(--edge))),
    0 calc(100% - var(--flare-left) - min(var(--flare-left), var(--edge)))
  );
}

/* Arc and fill share one box: (r + edge) square, its outer corner on the
   tab's side band and the panel's top band. */
.tab-arc,
.tab-active::before,
.tab-active::after {
  --e: min(var(--r), var(--edge));
  --size: calc(var(--r) + var(--e));
  position: absolute;
  bottom: 0;
  width: var(--size);
  height: var(--size);
  pointer-events: none;
}
.tab-arc {
  border: 0 solid var(--shell-edge);
  border-bottom-width: var(--e);
}
.tab-arc-left,
.tab-active::before {
  --r: var(--flare-left);
  right: 100%;
}
.tab-arc-right,
.tab-active::after {
  --r: var(--flare-right);
  left: 100%;
}
.tab-arc-left {
  border-right-width: var(--e);
  border-bottom-right-radius: 100%;
}
.tab-arc-right {
  border-left-width: var(--e);
  border-bottom-left-radius: 100%;
}
.tab-active::before,
.tab-active::after {
  content: "";
  --fill:
    transparent calc(var(--size) - 0.25px),
    var(--color-background) calc(var(--size) + 0.25px);
}
.tab-active::before {
  background: radial-gradient(circle at 0 0, var(--fill));
}
.tab-active::after {
  background: radial-gradient(circle at 100% 0, var(--fill));
}

/* Picked up: Sortable adds .sortable-chosen on pointerdown, before the
   browser snapshots the native drag image, so the dragged tab is drawn as a
   standalone rounded tab (no flares, no run-down into the panel). */
.tab-active.sortable-chosen {
  margin-bottom: 0;
  padding-bottom: 0;
  border-bottom-width: 1px;
  border-bottom-left-radius: var(--radius-xl);
  border-bottom-right-radius: var(--radius-xl);
}
.tab-active.sortable-chosen::before,
.tab-active.sortable-chosen::after,
.sortable-chosen > .tab-arc {
  display: none;
}
.tab-active.sortable-chosen > .tab-outline {
  bottom: calc(-1 * var(--edge, 1px));
  border-bottom: 1px solid var(--shell-edge);
  clip-path: none;
}
</style>
