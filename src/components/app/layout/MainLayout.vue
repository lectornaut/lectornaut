<script lang="ts" setup>
import { useSidebar } from "@/components/ui/sidebar"
import {
  IconArrowLeft,
  IconArrowRight,
  IconLayers,
  IconMaximize,
  IconMinimize,
  IconPlus,
  IconRefreshCcw,
  IconTerminal,
  IconX,
} from "@/data/icons"
import { sidebarTargetId } from "@/composables/useSidebarSlots"
import { usePopout } from "@/composables/usePopout"
import {
  SIDEBAR_FULL_REM,
  useSidebarAppearance,
} from "@/composables/useSidebarAppearance"
import { generateId } from "@/helpers/utilities"
import { emitter } from "@/modules/mitt"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import { useThemeStore } from "@/stores/themeStore"
import { storeToRefs } from "pinia"
import { SplitterPanel } from "reka-ui"

const { t } = useI18n()
const router = useRouter()

const { isMobile, open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar()

const uiPreferencesStore = useUiPreferencesStore()
const themeStore = useThemeStore()
const {
  leftPanelCollapsed,
  rightPanelCollapsed,
  bottomPanelCollapsed,
  sidebarPinned,
  sidebarExpanded,
} = storeToRefs(uiPreferencesStore)

const sidebarPanel = ref<InstanceType<typeof SplitterPanel>>()
const leftPanel = ref<InstanceType<typeof SplitterPanel>>()
const rightPanel = ref<InstanceType<typeof SplitterPanel>>()
const topPanel = ref<InstanceType<typeof SplitterPanel>>()
const bottomPanel = ref<InstanceType<typeof SplitterPanel>>()
const leftDockPanel = ref<InstanceType<typeof SplitterPanel>>()
const leftDockEl = ref<HTMLElement | null>(null)
const hasLeftDockContent = ref(false)
const rightDockPanel = ref<InstanceType<typeof SplitterPanel>>()
const { isDocked, isChatWindowOpen, closeChatWindow } = usePopout()
const hasRightDockContent = computed(
  () => isDocked.value && isChatWindowOpen.value
)

// Enables the flex-grow transition on every collapsible panel (see index.css).
// Kept off until the persisted layout is applied so first paint doesn't animate.
const animatePanels = ref(false)

// reka-ui panel sizes are expressed as percentages, but shadcn's collapsed
// icon rail is defined in rem units (`--sidebar-width-icon`). To keep the rail
// aligned with the sidebar at different root font sizes and browser zoom
// levels, convert the configured rem width into pixels and then into a
// percentage of the viewport width.
//
// A small fallback is used before the first viewport measurement so the rail
// doesn't briefly render at 0%.
const FALLBACK_RAIL_PX = 64
// shadcn's inset rail is `--sidebar-width-icon + --spacing(4) + 2px`; the 2px
// (room for the floating variant's ring) would all land on the right and push
// the icons off-centre, so the rail is just the icon width plus p-2 each side.
// MainSidebar's `group-data-[collapsible=icon]:w-full` makes the container match.
const SIDEBAR_INSET_PADDING_REM = 1

const { width: viewportWidth } = useWindowSize()

// The full-width Tabbar lines its toggle cluster up with this panel, so tabs
// start where the content panel does (see Tabbar's --sidebar-panel-width).
const { width: sidebarPanelWidth } = useElementSize(
  computed(() => sidebarPanel.value?.$el as HTMLElement | undefined)
)

const remToPanelPercent = (rem: number, fallbackPx: number) => {
  const rootFontSize =
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const px = rootFontSize * rem
  return (
    ((Number.isFinite(px) && px > 0 ? px : fallbackPx) / viewportWidth.value) *
    100
  )
}

// Full / labelled rail / icon rail / hidden, from the toggle + pin + Appearance
// prefs (see useSidebarAppearance). `railRem` is the rail on screen, or the one
// a full sidebar would collapse to.
const {
  view: sidebarView,
  collapsedView: sidebarCollapsedView,
  isRail,
  railRem,
} = useSidebarAppearance()

const iconRailPanelSize = computed(() => {
  if (!viewportWidth.value) return 4
  return remToPanelPercent(
    railRem.value + SIDEBAR_INSET_PADDING_REM,
    FALLBACK_RAIL_PX
  )
})

// The expanded sidebar gets the same treatment: SIDEBAR_FULL_REM's default,
// with drag room either side, so it stays that wide on any window instead of
// scaling with the viewport. Capped at 40% so a narrow desktop window still
// leaves room for the content.

const sidebarPanelSizes = computed(() => {
  if (!viewportWidth.value) return { min: 16, default: 20, max: 24 }
  const toPercent = (rem: number) =>
    Math.min(remToPanelPercent(rem, rem * 16), 40)
  return {
    min: toPercent(SIDEBAR_FULL_REM.min),
    default: toPercent(SIDEBAR_FULL_REM.default),
    max: toPercent(SIDEBAR_FULL_REM.max),
  }
})

// Mobile renders the sidebar as a Sheet portaled out of this panel, so a rail
// snap would leave an empty strip on the left with no content: no rail there.
const sidebarIsRail = computed(() => isRail.value && !isMobile.value)

// The panel is "collapsed" whenever the sidebar isn't full: at the rail width
// for a rail, at 0 when hidden. From full it collapses to the pinned rail, or
// to 0 when unpinned.
const sidebarPanelCollapsedSize = computed(() =>
  !isMobile.value && (isRail.value || sidebarCollapsedView.value !== "hidden")
    ? iconRailPanelSize.value
    : 0
)

const syncPanelCollapsed = (
  panel: InstanceType<typeof SplitterPanel> | undefined,
  collapsed: boolean,
  collapsedSize?: number,
  minSize?: number
) => {
  if (!panel) return
  if (collapsed) {
    if (!panel.isCollapsed) {
      // collapse() stores `sizeBeforeCollapse` so a later expand() restores
      // the user's previous width — preserve that path.
      panel.collapse()
    }
    if (collapsedSize !== undefined) {
      // Force the exact target width. reka-ui's internal
      // `reevaluatePanelConstraints` runs when the `:collapsed-size` prop
      // changes; if the panel still sits at the *old* collapsed-size,
      // `isPanelCollapsed` (size === collapsedSize) returns false against the
      // *new* target and the panel snaps to minSize (~15%) instead — the
      // "collapsible=none" width the user sees. resize() overrides that snap.
      // No-op when the panel is already at `collapsedSize`.
      panel.resize(collapsedSize)
    }
  } else if (panel.isCollapsed) {
    panel.expand()
  } else if (minSize !== undefined && (panel.getSize() ?? 0) < minSize) {
    // Rail -> full while the collapsed size changes too (unpinned: rail
    // width -> 0): reka no longer counts the rail as collapsed, so expand()
    // is a no-op and the panel strands below its min. Re-collapse to the new
    // size, then expand restores the pre-collapse width.
    panel.resize(collapsedSize ?? 0)
    panel.expand()
  }
}

const syncRightDockPanel = () => {
  syncPanelCollapsed(rightDockPanel.value, !hasRightDockContent.value)
}

const syncLeftDockPanel = () => {
  syncPanelCollapsed(
    leftDockPanel.value,
    !hasLeftDockContent.value || !themeStore.themeSettings.leftDockOpen
  )
}

// Content availability must not override the persisted open/closed preference.
const refreshLeftDockContent = () => {
  hasLeftDockContent.value = !!leftDockEl.value?.firstElementChild
}

useMutationObserver(leftDockEl, refreshLeftDockContent, { childList: true })
watch(
  [hasLeftDockContent, () => themeStore.themeSettings.leftDockOpen],
  () => void nextTick(syncLeftDockPanel)
)

watch(hasRightDockContent, () => void nextTick(syncRightDockPanel))

const applyPersistedPanelState = () => {
  syncPanelCollapsed(
    sidebarPanel.value,
    isMobile.value || !sidebarOpen.value,
    sidebarPanelCollapsedSize.value,
    sidebarPanelSizes.value.min
  )
  syncPanelCollapsed(leftPanel.value, leftPanelCollapsed.value)
  syncPanelCollapsed(rightPanel.value, rightPanelCollapsed.value)
  syncPanelCollapsed(bottomPanel.value, bottomPanelCollapsed.value)
  syncRightDockPanel()
}

// True while reka-ui is processing a constraint change (viewport resize or
// mobile flip). During this window, `panelDataArrayChanged` re-loads the saved
// layout and `validatePanelGroupLayout` can snap a stale value to the new
// `collapsedSize` — which fires a spurious `@collapse` event. We must NOT let
// that flip `sidebarOpen` to false, or the user's pinned-and-expanded sidebar
// collapses on its own when the window resizes. Set sync before reka-ui's
// pre-flush watchers run, cleared in nextTick once the cascade has settled.
const isPanelStateInTransition = ref(false)

// On a rail the handle is disabled, so any collapse/expand event is reka
// re-snapping to a new collapsed size, never the user: ignore it (an expand
// would otherwise read as a toggle, see AppShell's onProviderOpen). The one
// exception is a drag that collapsed a pinned sidebar to its rail and is now
// pulling it back out: the handle stays live until release, so honour it.
const sidebarDragging = ref(false)

// The sidebar handle spans the whole window, the others only the content row
// (between Tabbar and the status bar). Hand it the row's offsets so its hover
// line starts and ends where theirs do.
const contentRow = useTemplateRef<HTMLElement>("contentRow")
const mainGroup = useTemplateRef("mainGroup")
const { top: contentRowTop, bottom: contentRowBottom } =
  useElementBounding(contentRow)
const { top: mainGroupTop, bottom: mainGroupBottom } = useElementBounding(
  () => mainGroup.value?.$el as HTMLElement | undefined
)
const sidebarHandleInset = computed(() => ({
  "--handle-inset-start": `${contentRowTop.value - mainGroupTop.value}px`,
  "--handle-inset-end": `${mainGroupBottom.value - contentRowBottom.value}px`,
}))

// Rails have fixed widths, so reka's resize stays off there (and from a
// collapsed panel it only reports outward drags anyway). The handle becomes a
// gesture instead: drag out = expand, drag in = collapse (hide when
// unpinned). A hidden sidebar that would come back as a rail works the same
// way (drag out shows it): reka would only expand it at the full sidebar's
// 14rem min and then toggle on every crossing. On every view a double click
// (or Enter / Space) takes one inward step, or outward from a hidden or
// pinned collapsed sidebar, like the app's other resize handles.
const sidebarHidden = computed(() => sidebarView.value === "hidden")
const handleIsGesture = computed(
  () =>
    !isMobile.value &&
    (sidebarIsRail.value ||
      (sidebarHidden.value &&
        (themeStore.themeSettings.navigationLayout === "vertical" ||
          !sidebarExpanded.value)))
)
const RAIL_DRAG_PX = 12
// Below this a press on a resizing handle still counts as a click.
const CLICK_SLOP_PX = 3
// Set by any drag of the press, gesture or reka resize, so its release
// click (a resize that collapses to a rail included) doesn't step back.
let pressMoved = false
const stepSidebar = (outward: boolean) => {
  if (sidebarHidden.value) {
    if (outward) uiPreferencesStore.sidebarOpen = true
  } else if (!outward && !sidebarPinned.value) {
    // Unpinned, dragging in hides it, as dragging the full sidebar in does.
    uiPreferencesStore.sidebarOpen = false
  } else {
    sidebarExpanded.value = outward
  }
}
const toggleSidebarStep = () =>
  stepSidebar(
    sidebarHidden.value || (sidebarPinned.value && !sidebarExpanded.value)
  )
const onSidebarHandlePointerDown = (down: PointerEvent) => {
  if (isMobile.value || down.button !== 0) return
  pressMoved = false
  const gesture = handleIsGesture.value
  // A press released outside the window sends no pointerup here: stop on
  // pointercancel / blur, or on the first move with no button held.
  const stopMove = useEventListener(window, "pointermove", (move) => {
    if (move.buttons === 0) return stop()
    const dx = move.clientX - down.clientX
    if (pressMoved || Math.abs(dx) < (gesture ? RAIL_DRAG_PX : CLICK_SLOP_PX))
      return
    pressMoved = true
    if (gesture) stepSidebar(dx > 0)
  })
  const stopEnd = useEventListener(
    window,
    ["pointerup", "pointercancel", "blur"],
    () => stop()
  )
  const stop = () => {
    stopMove()
    stopEnd()
  }
}
const onSidebarHandleClick = (event: MouseEvent) => {
  // `detail` counts the clicks: act on the second only (a triple is ignored).
  if (isMobile.value || pressMoved || event.detail !== 2) return
  toggleSidebarStep()
}
// Reka owns arrows / Home / End while it resizes; on a gesture handle it
// ignores them, so arrows step there (Right = out, Left = in).
const onSidebarHandleKeydown = (event: KeyboardEvent) => {
  if (isMobile.value || event.repeat) return
  if (event.key === "Enter" || event.key === " ") toggleSidebarStep()
  else if (handleIsGesture.value && event.key === "ArrowRight")
    stepSidebar(true)
  else if (handleIsGesture.value && event.key === "ArrowLeft")
    stepSidebar(false)
  else return
  event.preventDefault()
}
const onSidebarPanelCollapse = () => {
  if (isMobile.value) return
  if (isPanelStateInTransition.value) return
  if (sidebarIsRail.value) return
  setSidebarOpen(false)
}

const onSidebarPanelExpand = () => {
  if (isMobile.value) return
  if (isPanelStateInTransition.value) return
  if (sidebarIsRail.value && !sidebarDragging.value) return
  setSidebarOpen(true)
}

const handleSidebarLeftToggle = () => {
  if (leftPanel.value?.isCollapsed) {
    leftPanel.value?.expand()
  } else {
    leftPanel.value?.collapse()
  }
}

const handleSidebarLeftCollapse = () => {
  if (!leftPanel.value?.isCollapsed) {
    leftPanel.value?.collapse()
  }
}

const handleSidebarLeftExpand = () => {
  if (leftPanel.value?.isCollapsed) {
    leftPanel.value?.expand()
  }
}

const handleSidebarRightToggle = () => {
  if (rightPanel.value?.isCollapsed) {
    rightPanel.value?.expand()
  } else {
    rightPanel.value?.collapse()
  }
}

const handleSidebarRightCollapse = () => {
  if (!rightPanel.value?.isCollapsed) {
    rightPanel.value?.collapse()
  }
}

const handleSidebarRightExpand = () => {
  if (rightPanel.value?.isCollapsed) {
    rightPanel.value?.expand()
  }
}

const handlePanelBottomToggle = () => {
  if (bottomPanel.value?.isCollapsed) {
    bottomPanel.value?.expand()
  } else {
    bottomPanel.value?.collapse()
  }
}

const handleLeftDockToggle = () => {
  themeStore.themeSettings.leftDockOpen = !themeStore.themeSettings.leftDockOpen
}

// Single list drives both the mount and unmount wiring below, so adding a
// handler can't accidentally skip its matching `.off`.
const panelEventHandlers = [
  ["Sidebar.Left.Toggle", handleSidebarLeftToggle],
  ["Sidebar.Left.Collapse", handleSidebarLeftCollapse],
  ["Sidebar.Left.Expand", handleSidebarLeftExpand],
  ["Sidebar.Right.Toggle", handleSidebarRightToggle],
  ["Sidebar.Right.Collapse", handleSidebarRightCollapse],
  ["Sidebar.Right.Expand", handleSidebarRightExpand],
  ["Panel.Bottom.Toggle", handlePanelBottomToggle],
  ["Dock.Left.Toggle", handleLeftDockToggle],
] as const

onMounted(async () => {
  await nextTick()
  applyPersistedPanelState()
  refreshLeftDockContent()
  syncLeftDockPanel()
  requestAnimationFrame(() => {
    animatePanels.value = true
  })

  for (const [event, handler] of panelEventHandlers) {
    emitter.on(event, handler)
  }
})

onUnmounted(() => {
  for (const [event, handler] of panelEventHandlers) {
    emitter.off(event, handler)
  }
})

watch(
  [
    sidebarOpen,
    sidebarPinned,
    sidebarView,
    leftPanelCollapsed,
    rightPanelCollapsed,
    bottomPanelCollapsed,
    isMobile,
    // Included so viewport-driven changes to `iconRailPanelSize` re-snap the
    // panel. Without this, dragging the window across the mobile breakpoint
    // (or any later resize while pinned) leaves the panel at minSize after
    // reka-ui's `reevaluatePanelConstraints` runs.
    sidebarPanelCollapsedSize,
    // Same for the rem-derived expanded min/max, which reka clamps the panel to.
    sidebarPanelSizes,
  ],
  () => {
    // Raise the flag *synchronously* in the watcher body. Vue's pre-flush
    // watchers run parent-first, so this fires before reka-ui's constraint
    // watcher inside the child `SplitterPanel`. Spurious `@collapse` events
    // from `validatePanelGroupLayout` snapping a stale saved layout to the new
    // `collapsedSize` get swallowed by `onSidebarPanelCollapse`'s guard.
    isPanelStateInTransition.value = true
    void nextTick(() => {
      applyPersistedPanelState()
      isPanelStateInTransition.value = false
    })
  }
)

const source = ref<{ id: string; label: string }[]>([])

const activeTab = ref<string>(source.value[0]?.id || "")

const newTab = () => {
  const id = generateId()
  source.value.push({ id, label: `Tab` })
  activeTab.value = id
}

const setActiveTab = (id: string) => {
  activeTab.value = id
}

const closeTab = (id: string) => {
  const index = source.value.findIndex((tab) => tab.id === id)
  if (index !== -1) {
    source.value.splice(index, 1)
    if (activeTab.value === id) {
      if (source.value.length > 0) {
        const newIndex = index === 0 ? 0 : index - 1
        if (source.value[newIndex]) {
          activeTab.value = `tab-${source.value[newIndex].id}`
        } else {
          activeTab.value = ""
        }
      } else {
        activeTab.value = ""
      }
    }
  }
}
</script>

<template>
  <!-- PROTOTYPE: full-width Tabbar above the sidebar + content. -->
  <div
    class="flex size-full min-h-0 min-w-0 flex-col"
    :style="{ '--sidebar-panel-width': `${sidebarPanelWidth}px` }"
  >
    <Tabbar />
    <ResizablePanelGroup
      ref="mainGroup"
      direction="horizontal"
      auto-save-id="app-main-layout"
      class="min-h-0 grow"
      :class="{ 'animate-layout-panels': animatePanels }"
    >
      <ResizablePanel
        ref="sidebarPanel"
        collapsible
        :min-size="sidebarPanelSizes.min"
        :default-size="sidebarPanelSizes.default"
        :max-size="sidebarPanelSizes.max"
        :collapsed-size="sidebarPanelCollapsedSize"
        :inert="
          sidebarPanel?.isCollapsed && (sidebarView === 'hidden' || isMobile)
        "
        @collapse="onSidebarPanelCollapse"
        @expand="onSidebarPanelExpand"
      >
        <MainSidebar />
      </ResizablePanel>
      <!-- Always mounted: reka warns, and the group's handle indices shift,
         when a handle unmounts. On a rail it's disabled for reka and driven
         by the toggle gesture above. -->
      <LayoutResizeHandle
        :disabled="handleIsGesture"
        :gesture="handleIsGesture"
        :style="sidebarHandleInset"
        fade
        class="z-30"
        :collapsed="sidebarPanel?.isCollapsed"
        @dragging="sidebarDragging = $event"
        @pointerdown="onSidebarHandlePointerDown"
        @click="onSidebarHandleClick"
        @keydown="onSidebarHandleKeydown"
      />
      <ResizablePanel as-child>
        <SidebarInset class="bg-transparent">
          <div class="flex min-h-0 min-w-0 grow flex-col">
            <div
              ref="contentRow"
              class="flex min-h-0 min-w-0 grow self-stretch overscroll-none scroll-smooth px-2 transition-[padding] duration-200 ease-in-out"
              :class="{ 'pl-0': !isMobile && sidebarView !== 'hidden' }"
            >
              <ResizablePanelGroup
                direction="horizontal"
                auto-save-id="app-dock-layout"
                class="min-h-0 min-w-0"
                :class="{ 'animate-layout-panels': animatePanels }"
              >
                <ResizablePanel
                  id="app-left-dock"
                  ref="leftDockPanel"
                  collapsible
                  :default-size="22"
                  :min-size="16"
                  :max-size="36"
                  :collapsed-size="0"
                  class="min-h-0 min-w-0"
                  :inert="leftDockPanel?.isCollapsed"
                  @collapse="
                    animatePanels &&
                    hasLeftDockContent &&
                    (themeStore.themeSettings.leftDockOpen = false)
                  "
                >
                  <!-- pr-2: the gutter to the next panel lives inside this one
                     (see LayoutResizeHandle), clipped away as it collapses. -->
                  <div class="size-full min-h-0 min-w-0 pr-2">
                    <div
                      id="left-dock"
                      ref="leftDockEl"
                      class="bg-background flex size-full min-h-0 min-w-0 flex-col overflow-clip rounded-3xl border border-(--shell-edge)"
                    ></div>
                  </div>
                </ResizablePanel>
                <!-- Keep both handles mounted so their panel indices stay stable. -->
                <LayoutResizeHandle
                  gutter="before"
                  :visible="
                    hasLeftDockContent && themeStore.themeSettings.leftDockOpen
                  "
                  :disabled="
                    !hasLeftDockContent ||
                    !themeStore.themeSettings.leftDockOpen
                  "
                  @dblclick="handleLeftDockToggle"
                />
                <ResizablePanel
                  id="app-dock-content"
                  :default-size="46"
                  :min-size="32"
                  :max-size="100"
                  class="min-h-0 min-w-0"
                >
                  <ResizablePanelGroup
                    :style="{ overflow: 'clip' }"
                    :class="[
                      'size-full min-h-0 min-w-0 rounded-3xl',
                      { 'animate-layout-panels': animatePanels },
                    ]"
                    direction="horizontal"
                    auto-save-id="app-horizontal-layout"
                  >
                    <ContextMenu>
                      <ContextMenuTrigger as-child>
                        <ResizablePanel
                          ref="leftPanel"
                          class="rounded-3xl"
                          collapsible
                          :min-size="18"
                          :default-size="22"
                          :max-size="30"
                          :collapsed-size="0"
                          as-child
                          :inert="leftPanel?.isCollapsed"
                          @collapse="leftPanelCollapsed = true"
                          @expand="leftPanelCollapsed = false"
                        >
                          <div class="grid size-full min-h-0 min-w-0">
                            <div class="min-h-0 min-w-0 pr-2">
                              <div
                                :id="sidebarTargetId('left')"
                                class="h-full grow overflow-clip rounded-3xl"
                              ></div>
                            </div>
                          </div>
                        </ResizablePanel>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem @click="leftPanel?.collapse()">
                          <IconX /> {{ t("tooltips.closePanel") }}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                    <LayoutResizeHandle
                      gutter="before"
                      :collapsed="leftPanel?.isCollapsed"
                      @dblclick="
                        leftPanel?.isCollapsed
                          ? leftPanel?.expand()
                          : leftPanel?.collapse()
                      "
                    />
                    <ResizablePanel>
                      <ResizablePanelGroup
                        :style="{ overflow: 'clip' }"
                        :class="[
                          'size-full min-h-0 min-w-0 rounded-3xl',
                          { 'animate-layout-panels': animatePanels },
                        ]"
                        direction="vertical"
                        auto-save-id="app-vertical-layout"
                      >
                        <ContextMenu>
                          <ContextMenuTrigger as-child>
                            <ResizablePanel
                              ref="topPanel"
                              class="rounded-3xl"
                              collapsible
                              :min-size="15"
                              :default-size="78"
                              :max-size="100"
                              :collapsed-size="0"
                              as-child
                              :inert="topPanel?.isCollapsed"
                            >
                              <!-- The panel clips (reka sets overflow: hidden on it), so the
                                 bordered surface is a wrapper inside it, like the docks'
                                 own: its outline then paints in the border band.
                                 data-tab-surface: the Tabbar's active tab fuses into this
                                 surface (outline in index.css). -->
                              <div class="flex min-h-0 min-w-0 grow flex-col">
                                <div
                                  data-tab-surface
                                  class="bg-background relative flex size-full min-h-0 min-w-0 flex-col rounded-3xl border border-transparent bg-clip-padding"
                                >
                                  <!-- Non-scrollable sub-header with backdrop blur -->
                                  <SubNavigation />
                                  <!-- Scrollable content area -->
                                  <div
                                    class="flex min-h-0 min-w-0 grow flex-col overflow-clip"
                                  >
                                    <ScrollContainer>
                                      <RouterView />
                                    </ScrollContainer>
                                  </div>
                                </div>
                              </div>
                            </ResizablePanel>
                          </ContextMenuTrigger>
                          <ContextMenuContent>
                            <ContextMenuItem @click="router.go(0)">
                              <IconRefreshCcw /> {{ t("actions.refresh") }}
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem @click="router.go(-1)">
                              <IconArrowLeft /> {{ t("actions.goBack") }}
                            </ContextMenuItem>
                            <ContextMenuItem @click="router.go(1)">
                              <IconArrowRight /> {{ t("actions.goForward") }}
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                        <LayoutResizeHandle
                          gutter="after"
                          direction="vertical"
                          side="bottom"
                          class="z-10"
                          :collapsed="bottomPanel?.isCollapsed"
                          @dblclick="
                            bottomPanel?.isCollapsed
                              ? bottomPanel?.expand()
                              : bottomPanel?.collapse()
                          "
                        />
                        <ContextMenu>
                          <ContextMenuTrigger as-child>
                            <ResizablePanel
                              ref="bottomPanel"
                              class="rounded-3xl"
                              collapsible
                              :min-size="15"
                              :default-size="22"
                              :max-size="100"
                              :collapsed-size="0"
                              as-child
                              :inert="bottomPanel?.isCollapsed"
                              @collapse="bottomPanelCollapsed = true"
                              @expand="bottomPanelCollapsed = false"
                            >
                              <Tabs
                                v-model="activeTab"
                                class="size-full min-h-0 min-w-0"
                              >
                                <!-- The gutter above lives here; it closes with the main
                                   panel's collapse (data-panel-gap, index.css). -->
                                <div
                                  data-panel-gap
                                  class="size-full min-h-0 min-w-0"
                                  :class="{ 'pt-2': !topPanel?.isCollapsed }"
                                >
                                  <div
                                    id="bottom-sidebar"
                                    class="bg-background flex size-full min-h-0 min-w-0 flex-col overflow-clip overscroll-none rounded-3xl"
                                  >
                                    <div class="flex gap-2 p-2">
                                      <div
                                        class="relative flex min-w-0 grow gap-2"
                                      >
                                        <TabsList
                                          v-if="source.length > 0"
                                          class="flex min-w-0 items-stretch gap-2 bg-transparent p-0"
                                        >
                                          <TabsTrigger
                                            v-for="tab in source"
                                            :key="tab.id"
                                            :value="tab.id"
                                            class="hover:bg-secondary/50 data-[state=inactive]:text-secondary-foreground/50 data-[state=inactive]:bg-secondary/50 group size-full w-60 max-w-60 min-w-0 border-0 pr-1!"
                                            :class="{
                                              'min-w-40': tab.id === activeTab,
                                              'bg-secondary! shadow-none!':
                                                tab.id === activeTab,
                                            }"
                                            @click="setActiveTab(tab.id)"
                                          >
                                            <IconTerminal />
                                            <span
                                              class="flex grow items-center truncate"
                                            >
                                              {{ tab.label }}
                                            </span>
                                            <TooltipProvider>
                                              <Tooltip>
                                                <TooltipTrigger as-child>
                                                  <InputGroupButton
                                                    :aria-label="
                                                      t(
                                                        'layouts.app.tabs.close'
                                                      )
                                                    "
                                                    variant="ghost"
                                                    size="icon-xs"
                                                    class="invisible group-hover:visible"
                                                    @click.stop.prevent="
                                                      closeTab(tab.id)
                                                    "
                                                  >
                                                    <IconX />
                                                  </InputGroupButton>
                                                </TooltipTrigger>
                                                <TooltipContent>
                                                  {{
                                                    t("layouts.app.tabs.close")
                                                  }}
                                                </TooltipContent>
                                              </Tooltip>
                                            </TooltipProvider>
                                          </TabsTrigger>
                                        </TabsList>
                                        <div
                                          class="sticky right-0 z-30 flex shrink-0 items-center"
                                        >
                                          <TooltipProvider>
                                            <Tooltip>
                                              <TooltipTrigger as-child>
                                                <Button
                                                  :aria-label="
                                                    t('layouts.app.tabs.new')
                                                  "
                                                  variant="ghost"
                                                  size="icon"
                                                  @click="newTab()"
                                                >
                                                  <IconPlus />
                                                </Button>
                                              </TooltipTrigger>
                                              <TooltipContent>
                                                {{ t("layouts.app.tabs.new") }}
                                              </TooltipContent>
                                            </Tooltip>
                                          </TooltipProvider>
                                        </div>
                                      </div>
                                      <div
                                        class="flex shrink-0 items-center justify-end gap-2"
                                      >
                                        <ButtonGroup>
                                          <TooltipProvider>
                                            <Tooltip>
                                              <TooltipTrigger as-child>
                                                <Button
                                                  :aria-label="
                                                    topPanel?.isCollapsed
                                                      ? t(
                                                          'layouts.app.panel.minimize'
                                                        )
                                                      : t(
                                                          'layouts.app.panel.maximize'
                                                        )
                                                  "
                                                  variant="outline"
                                                  size="icon"
                                                  @click="
                                                    topPanel?.isCollapsed
                                                      ? topPanel?.expand()
                                                      : topPanel?.collapse()
                                                  "
                                                >
                                                  <IconMinimize
                                                    v-if="topPanel?.isCollapsed"
                                                  />
                                                  <IconMaximize v-else />
                                                </Button>
                                              </TooltipTrigger>
                                              <TooltipContent>
                                                {{
                                                  topPanel?.isCollapsed
                                                    ? t(
                                                        "layouts.app.panel.minimize"
                                                      )
                                                    : t(
                                                        "layouts.app.panel.maximize"
                                                      )
                                                }}
                                              </TooltipContent>
                                            </Tooltip>
                                            <Tooltip>
                                              <TooltipTrigger as-child>
                                                <Button
                                                  :aria-label="
                                                    t('layouts.app.panel.close')
                                                  "
                                                  variant="outline"
                                                  size="icon"
                                                  @click="
                                                    bottomPanel?.collapse()
                                                  "
                                                >
                                                  <IconX />
                                                </Button>
                                              </TooltipTrigger>
                                              <TooltipContent>
                                                {{
                                                  t("layouts.app.panel.close")
                                                }}
                                              </TooltipContent>
                                            </Tooltip>
                                          </TooltipProvider>
                                        </ButtonGroup>
                                      </div>
                                    </div>
                                    <ScrollContainer>
                                      <TabsContent
                                        v-for="tab in source"
                                        :key="tab.id"
                                        :value="tab.id"
                                      >
                                        <Terminal />
                                      </TabsContent>
                                      <Empty v-if="source.length === 0">
                                        <EmptyHeader>
                                          <EmptyMedia variant="icon">
                                            <IconLayers />
                                          </EmptyMedia>
                                          <EmptyTitle>
                                            {{
                                              t(
                                                "layouts.app.empty.console.title"
                                              )
                                            }}
                                          </EmptyTitle>
                                          <EmptyDescription>
                                            {{
                                              t(
                                                "layouts.app.empty.console.description"
                                              )
                                            }}
                                          </EmptyDescription>
                                        </EmptyHeader>
                                        <EmptyContent>
                                          <Button
                                            variant="outline"
                                            @click="newTab()"
                                          >
                                            {{
                                              t(
                                                "layouts.app.empty.console.action"
                                              )
                                            }}
                                          </Button>
                                        </EmptyContent>
                                      </Empty>
                                    </ScrollContainer>
                                  </div>
                                </div>
                              </Tabs>
                            </ResizablePanel>
                          </ContextMenuTrigger>
                          <ContextMenuContent>
                            <ContextMenuItem
                              @click="
                                topPanel?.isCollapsed
                                  ? topPanel?.expand()
                                  : topPanel?.collapse()
                              "
                            >
                              <IconMinimize v-if="topPanel?.isCollapsed" />
                              <IconMaximize v-else />
                              {{
                                topPanel?.isCollapsed
                                  ? t("layouts.app.panel.collapse")
                                  : t("layouts.app.panel.expand")
                              }}
                            </ContextMenuItem>
                            <ContextMenuItem @click="bottomPanel?.collapse()">
                              <IconX /> {{ t("layouts.app.panel.close") }}
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                      </ResizablePanelGroup>
                    </ResizablePanel>
                    <LayoutResizeHandle
                      gutter="after"
                      side="left"
                      :collapsed="rightPanel?.isCollapsed"
                      @dblclick="
                        rightPanel?.isCollapsed
                          ? rightPanel?.expand()
                          : rightPanel?.collapse()
                      "
                    />
                    <ContextMenu>
                      <ContextMenuTrigger as-child>
                        <ResizablePanel
                          ref="rightPanel"
                          class="rounded-3xl"
                          collapsible
                          :min-size="22"
                          :default-size="28"
                          :max-size="38"
                          :collapsed-size="0"
                          as-child
                          :inert="rightPanel?.isCollapsed"
                          @collapse="rightPanelCollapsed = true"
                          @expand="rightPanelCollapsed = false"
                        >
                          <div class="grid size-full min-h-0 min-w-0">
                            <div class="min-h-0 min-w-0 pl-2">
                              <div
                                :id="sidebarTargetId('right')"
                                class="h-full grow overflow-clip rounded-3xl"
                              ></div>
                            </div>
                          </div>
                        </ResizablePanel>
                      </ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem @click="rightPanel?.collapse()">
                          <IconX /> {{ t("layouts.app.panel.close") }}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  </ResizablePanelGroup>
                </ResizablePanel>
                <LayoutResizeHandle
                  gutter="after"
                  side="left"
                  :visible="hasRightDockContent"
                  :collapsed="rightDockPanel?.isCollapsed"
                  :disabled="!hasRightDockContent"
                  @dblclick="
                    rightDockPanel?.isCollapsed
                      ? rightDockPanel?.expand()
                      : rightDockPanel?.collapse()
                  "
                />
                <ResizablePanel
                  id="app-right-dock"
                  ref="rightDockPanel"
                  collapsible
                  :default-size="32"
                  :min-size="24"
                  :max-size="50"
                  :collapsed-size="0"
                  class="min-h-0 min-w-0"
                  @collapse="
                    animatePanels && hasRightDockContent && closeChatWindow()
                  "
                >
                  <div class="size-full min-h-0 min-w-0 pl-2">
                    <AiChatWindow />
                  </div>
                </ResizablePanel>
              </ResizablePanelGroup>
            </div>
            <BottomBar />
          </div>
        </SidebarInset>
      </ResizablePanel>
    </ResizablePanelGroup>
  </div>
</template>
