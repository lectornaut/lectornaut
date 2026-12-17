<script lang="ts" setup>
import { isTauri } from "@/composables/usePlatform"
import {
  SIDEBAR_FULL_REM,
  useSidebarAppearance,
} from "@/composables/useSidebarAppearance"
import { useTeamActions } from "@/composables/useTeamActions"
import { useWorkspaceActions } from "@/composables/useWorkspaceActions"
import { emitter } from "@/modules/mitt"
import { useBillingStore } from "@/stores/billingStore"
import { useThemeStore } from "@/stores/themeStore"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import type { IWorkflow } from "@/types/domain"
import { listen } from "@tauri-apps/api/event"
import { storeToRefs } from "pinia"

const { currentTeam, isLoading: isTeamLoading } = useTeamActions()

const { currentWorkspace, isBootstrapping: isWorkspaceBootstrapping } =
  useWorkspaceActions()
const uiPreferencesStore = useUiPreferencesStore()
const { sidebarOpen, sidebarPinned, sidebarExpanded } =
  storeToRefs(uiPreferencesStore)

const themeStore = useThemeStore()
const { themeSettings } = storeToRefs(themeStore)
// The OS Reduce Transparency setting wins over the in-app toggle. On macOS
// Tauri the native vibrancy view already goes opaque; this covers browsers.
const reduceTransparency = useMediaQuery(
  "(prefers-reduced-transparency: reduce)"
)
const isSidebarTranslucent = computed(
  () => themeSettings.value.translucentSidebar && !reduceTransparency.value
)

// shadcn's `open` means "showing the full-width sidebar"; useSidebarAppearance
// maps the pin, expand/collapse and layout switches to full / rail / hidden.
// ⌘B (shadcn's toggle) flips expand/collapse when pinned, shown/hidden when not.
const { view: sidebarView, railRem } = useSidebarAppearance()
const providerOpen = computed(() => sidebarView.value === "full")
const onProviderOpen = (next: boolean) => {
  const flag = sidebarPinned.value ? sidebarExpanded : sidebarOpen
  const fullReachable =
    themeSettings.value.navigationLayout === "horizontal" &&
    (sidebarPinned.value || sidebarExpanded.value)
  if (fullReachable) flag.value = next
  // No full state to toggle out of, so shadcn's open stays false and its
  // setOpen(!open) always asks for true: treat it as a toggle.
  else if (next) flag.value = !flag.value
}

const billingStore = useBillingStore()
const { canUseFeature } = billingStore

const hasPaidPlan = computed(() => canUseFeature("paid"))

const teamPlanGateSkipMap = useLocalStorage<Record<string, true>>(
  "team-plan-gate-skip-map",
  {}
)

const isPlanGateSkippedForCurrentTeam = computed(() => {
  const teamId = currentTeam.value?.id
  if (!teamId) return false
  return Boolean(teamPlanGateSkipMap.value[teamId])
})

const showTeamPlanSelector = computed(() => {
  if (!currentTeam.value?.id || !currentWorkspace.value?.id) return false
  return !hasPaidPlan.value && !isPlanGateSkippedForCurrentTeam.value
})

const skipTeamPlanGateForCurrentTeam = () => {
  const teamId = currentTeam.value?.id
  if (!teamId) return

  teamPlanGateSkipMap.value = {
    ...teamPlanGateSkipMap.value,
    [teamId]: true,
  }
}

watch(
  [() => currentTeam.value?.id, hasPaidPlan],
  ([teamId, hasActive]) => {
    if (!teamId || !hasActive || !teamPlanGateSkipMap.value[teamId]) {
      return
    }

    const nextSkippedMap = { ...teamPlanGateSkipMap.value }
    delete nextSkippedMap[teamId]
    teamPlanGateSkipMap.value = nextSkippedMap
  },
  { immediate: true }
)

onMounted(async () => {
  if (isTauri.value) {
    await listen("tray-action", (event) => {
      if (event.payload === "settings") {
        emitter.emit("Dialog.Settings.Open", "preferences")
      } else if (
        typeof event.payload === "string" &&
        event.payload.startsWith("emit:")
      ) {
        // Native menu bar commands (src-tauri/src/lib.rs `create_app_menu`).
        emitter.emit(event.payload.slice(5))
      }
    })
  }
})

// Global custom-workflow editor — the sibling of the agents/tools dialogs
// below, opened via `Dialog.CustomWorkflow.Open` (no payload = create, an
// IWorkflow = edit). Mounted lazily on first open so the workflows store isn't
// instantiated until a surface (e.g. the sidebar "Create New" menu) needs it.
const workflowEditorMounted = ref(false)
const workflowEditorOpen = ref(false)
const editingWorkflow = ref<IWorkflow | null>(null)
const openWorkflowEditor = async (payload: unknown) => {
  editingWorkflow.value =
    payload && typeof payload === "object" ? (payload as IWorkflow) : null
  // Mount closed first, then open on the next tick: the editor seeds its form
  // on the dialog's false→true transition, which wouldn't fire if it mounted
  // already-open.
  if (!workflowEditorMounted.value) {
    workflowEditorMounted.value = true
    await nextTick()
  }
  workflowEditorOpen.value = true
}
emitter.on("Dialog.CustomWorkflow.Open", openWorkflowEditor)
onBeforeUnmount(() =>
  emitter.off("Dialog.CustomWorkflow.Open", openWorkflowEditor)
)

// Global "create workspace" dialog. Lives here, not in the sidebar's
// WorkspaceSwitcher, so ⌘K / the Create menu reach exactly one listener even
// when the sidebar is unmounted (mobile sheet) or mounted twice (hover peek).
const createWorkspaceOpen = ref(false)
const openCreateWorkspace = () => {
  createWorkspaceOpen.value = true
}
emitter.on("Dialog.CreateWorkspace.Open", openCreateWorkspace)
onBeforeUnmount(() =>
  emitter.off("Dialog.CreateWorkspace.Open", openCreateWorkspace)
)
</script>

<template>
  <SidebarProvider
    :open="providerOpen"
    :class="{ 'bg-transparent!': isSidebarTranslucent }"
    :style="{
      '--sidebar-width': `${SIDEBAR_FULL_REM.default}rem`,
      '--sidebar-width-icon': `${railRem}rem`,
    }"
    @update:open="onProviderOpen"
  >
    <div class="flex size-full min-h-0 min-w-0 grow flex-col overflow-clip">
      <div class="flex min-h-0 min-w-0 grow" data-tauri-drag-region>
        <LoadingState v-if="isTeamLoading || isWorkspaceBootstrapping" />
        <TeamSelector v-else-if="!currentTeam" />
        <WorkspaceSelector v-else-if="!currentWorkspace" />
        <TeamPlanSelector
          v-else-if="showTeamPlanSelector"
          @skip="skipTeamPlanGateForCurrentTeam"
        />
        <MainLayout v-else />
      </div>
    </div>
    <CommandK />
    <Changelog />
    <Shortcuts />
    <Settings />
    <!--
      Global custom agents management dialog. Mounted at the app
      layout level so any surface (Settings → Tools cog, Agents
      sidebar "New agent" button) can open it via the
      `Dialog.CustomAgents.Open` mitt event without needing the
      Settings dialog to be open first.
    -->
    <SettingsCustomAgents />
    <!--
      Custom tools editor dialog — sibling of the custom agents
      dialog. Listens for `Dialog.CustomTools.Open` so settings rows
      (and, in the future, the composer's tool drawer) can open it
      from anywhere without depending on the Settings shell.
    -->
    <SettingsCustomTools />
    <!--
      Custom workflow editor dialog — same global-dialog pattern as the
      agents/tools dialogs above, but mounted lazily (the workflows store is
      heavier) once `Dialog.CustomWorkflow.Open` first fires.
    -->
    <WorkspaceDialog v-model:open="createWorkspaceOpen" mode="create" />
    <SettingsCustomWorkflow
      v-if="workflowEditorMounted"
      v-model:open="workflowEditorOpen"
      :workflow="editingWorkflow"
    />
  </SidebarProvider>
</template>
