import { SIDEBAR_WIDTH_ICON } from "@/components/ui/sidebar/utils"
import { useThemeStore } from "@/stores/themeStore"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import { storeToRefs } from "pinia"

/**
 * What the main sidebar shows right now (desktop; mobile is always the Sheet).
 *   full   - the wide sidebar
 *   labels - narrow rail, icon over caption
 *   icons  - narrow rail, icons only
 *   hidden - slid off screen
 */
export type SidebarView = "full" | "labels" | "icons" | "hidden"

/** Rail widths before the inset's p-2 frame (see MainLayout). */
export const SIDEBAR_RAIL_REM = {
  // 4.5rem buttons fit "Workflows" at 11px (Navigation drops its group padding).
  labels: 4.5,
  icons: Number.parseFloat(SIDEBAR_WIDTH_ICON),
} as const

/**
 * Full sidebar widths: its default, and the range its resize handle allows.
 * MainLayout sizes the panel from these; AppShell feeds the default to
 * shadcn's --sidebar-width (hover peek card, sidebar gap).
 */
export const SIDEBAR_FULL_REM = { default: 14, min: 12, max: 18 } as const

/**
 * Single derivation of the sidebar's look from three independent switches, so
 * AppShell, MainLayout, MainSidebar, Navigation and Tabbar can't disagree:
 *   sidebarPinned    - docked (pinned) or offcanvas (unpinned)
 *   sidebarExpanded  - icons + text (expanded) or icons only (collapsed)
 *   navigationLayout - where the text goes when expanded: beside the icon
 *                      (horizontal = full width) or under it (vertical = rail)
 * Plus `sidebarOpen`, shown/hidden, which only matters while unpinned.
 */
export function useSidebarAppearance() {
  const { sidebarOpen, sidebarPinned, sidebarExpanded } = storeToRefs(
    useUiPreferencesStore()
  )
  const { themeSettings } = storeToRefs(useThemeStore())

  const view = computed<SidebarView>(() => {
    if (!sidebarPinned.value && !sidebarOpen.value) return "hidden"
    if (!sidebarExpanded.value) return "icons"
    return themeSettings.value.navigationLayout === "vertical"
      ? "labels"
      : "full"
  })

  // What the wide sidebar gives way to when it isn't showing.
  const collapsedView = computed<SidebarView>(() =>
    sidebarPinned.value ? "icons" : "hidden"
  )

  const isRail = computed(
    () => view.value === "labels" || view.value === "icons"
  )

  const railRem = computed(() =>
    view.value === "labels" ? SIDEBAR_RAIL_REM.labels : SIDEBAR_RAIL_REM.icons
  )

  return { view, collapsedView, isRail, railRem }
}
