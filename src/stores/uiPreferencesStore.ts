/**
 * UI Preferences Store
 * ====================
 *
 * Owns the per-user layout UI preferences: sidebar open/pinned state, the
 * left/right/bottom panel collapse flags, the Agents-section visibility, the
 * per-agent visibility map, and which chat the chat panel shows per workspace.
 *
 * Each flag writes to localStorage instantly and is saved to the per-user
 * `users/{uid}/layout/navigation` document's `ui`/`agentVisibility`/`chatPanels`
 * subfields.
 * That doc is shared with `useNavigationStore` (which owns the
 * `visibleItems`/`order` subfields): `safeSetDocument` merges, so the two stores
 * never clobber each other, and the realtime read is de-duplicated by TanStack
 * Query even though both stores call `useDocumentQuery` on it.
 *
 * All of it follows the user live to every device and window. Which agents are
 * shown is chosen per team.
 */

import {
  assignValues,
  readValues,
  useSyncedRecord,
  type SyncedValues,
} from "@/composables/useSyncedRecord"
import { CHAT_PANEL_SELECTIONS_KEY } from "@/helpers/accountStorage"
import { firestore } from "@/modules/firebase"
import { useAuthStore } from "@/stores/authStore"
import type { LayoutNavigationDoc } from "@/types/layout"
import { useDocumentQuery } from "@/utils/firebase/firebase-query"
import { safeSetDocument as safeSetDoc } from "@/utils/firebase/firebase-sync-engine"
import { useStorage } from "@vueuse/core"
import { doc } from "firebase/firestore"
import { defineStore } from "pinia"
import { useCurrentUser } from "vuefire"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const asNavigationDoc = (value: unknown): LayoutNavigationDoc | null =>
  isRecord(value) ? (value as LayoutNavigationDoc) : null

/** Team id, then agent id → shown. */
type AgentVisibility = Record<string, Record<string, boolean>>

/**
 * Team id, then workspace id → the chat panel's selection. Kept as JSON because
 * saving merges objects field by field, which would mix two selections.
 */
type ChatPanels = Record<string, Record<string, string>>

export const useUiPreferencesStore = defineStore("uiPreferences", () => {
  const user = useCurrentUser()
  const authStore = useAuthStore()

  // ==========================================================================
  // State
  // ==========================================================================

  // Keys are stable contracts — never rename them.
  const stored = <T extends boolean | AgentVisibility | ChatPanels>(
    key: string,
    initial: T
  ) => useStorage<T>(key, initial, undefined, { listenToStorageChanges: false })

  const sidebarOpen = stored<boolean>("layout.sidebar.open", true)
  // When pinned, MainSidebar collapses to an icon rail instead of sliding
  // offscreen. Same lane as `sidebarOpen`.
  const sidebarPinned = stored<boolean>("layout.sidebar.pinned", true)
  // Expand (icons + text) vs collapse (icons only). Separate from `sidebarOpen`,
  // which is shown/hidden and only matters while unpinned (offcanvas). Same lane.
  const sidebarExpanded = stored<boolean>("layout.sidebar.expanded", true)
  const leftPanelCollapsed = stored<boolean>(
    "layout.panel.left.collapsed",
    false
  )
  const rightPanelCollapsed = stored<boolean>(
    "layout.panel.right.collapsed",
    false
  )
  const bottomPanelCollapsed = stored<boolean>(
    "layout.panel.bottom.collapsed",
    true
  )
  // Visibility of the whole Agents section in the sidebar footer. Defaults
  // visible so existing users keep seeing it.
  const agentsSidebarVisible = stored<boolean>(
    "layout.sidebar.agents.visible",
    true
  )
  // Opt-out semantics: a missing key means visible, so newly-added agents
  // appear on their own.
  const agentVisibility = stored<AgentVisibility>(
    "layout.sidebar.agents.visibility",
    {}
  )

  const chatPanels = stored<ChatPanels>(CHAT_PANEL_SELECTIONS_KEY, {})

  // Opt-out lookup: only an explicit `false` hides an agent. Reading the ref
  // here keeps template/computed callers reactive.
  const isAgentVisible = (agentId: string): boolean =>
    agentVisibility.value[authStore.currentTeamId ?? ""]?.[agentId] !== false

  // Toggle a single agent's visibility. Writes an explicit boolean (never
  // deletes the key) so re-showing an agent overrides a remote `false` under
  // Firestore merge semantics.
  function setAgentVisible(agentId: string, visible: boolean): void {
    const teamId = authStore.currentTeamId
    if (!teamId || isAgentVisible(agentId) === visible) return
    agentVisibility.value = {
      ...agentVisibility.value,
      [teamId]: { ...agentVisibility.value[teamId], [agentId]: visible },
    }
  }

  // ==========================================================================
  // Firestore document ref + read
  // ==========================================================================

  const navigationDocRef = computed(() => {
    const uid = user.value?.uid
    if (!uid) return null
    return doc(firestore, "users", uid, "layout", "navigation")
  })

  // Realtime read of the shared navigation doc. We consume only the
  // `ui`/`agentVisibility`/`chatPanels` subfields; `useNavigationStore` consumes the
  // `visibleItems`/`order` subfields off the same (de-duplicated) listener.
  const { data: navDocData } = useDocumentQuery(navigationDocRef)

  // ==========================================================================
  // Sync
  // ==========================================================================

  const flags = {
    sidebarOpen,
    sidebarPinned,
    sidebarExpanded,
    leftPanelCollapsed,
    rightPanelCollapsed,
    bottomPanelCollapsed,
    agentsSidebarVisible,
  }
  // One flat record: the flags above, then one `agent:{teamId}/{agentId}` key
  // per agent and one `chat:{teamId}/{workspaceId}` key per workspace.
  const AGENT_PREFIX = "agent:"
  const CHAT_PREFIX = "chat:"
  const withTeamKeys = (
    prefix: string,
    byTeam: Record<string, SyncedValues>
  ): SyncedValues =>
    Object.fromEntries(
      Object.entries(byTeam).flatMap(([teamId, entries]) =>
        Object.entries(entries).map(([id, value]) => [
          `${prefix}${teamId}/${id}`,
          value,
        ])
      )
    )
  const splitTeamKeys = (values: Record<string, unknown>) => {
    const ui: Record<string, unknown> = {}
    const agents: AgentVisibility = {}
    const chats: ChatPanels = {}
    for (const [key, value] of Object.entries(values)) {
      const [teamId = "", id = ""] = key.slice(key.indexOf(":") + 1).split("/")
      if (key.startsWith(AGENT_PREFIX)) {
        agents[teamId] = { ...agents[teamId], [id]: value === true }
      } else if (key.startsWith(CHAT_PREFIX)) {
        chats[teamId] = { ...chats[teamId], [id]: String(value) }
      } else {
        ui[key] = value
      }
    }
    return { ui, agents, chats }
  }

  useSyncedRecord({
    name: "uiPreferences",
    local: computed({
      get: () => ({
        ...readValues(flags),
        ...withTeamKeys(AGENT_PREFIX, agentVisibility.value),
        ...withTeamKeys(CHAT_PREFIX, chatPanels.value),
      }),
      set: (values) => {
        assignValues(flags, values)
        const { agents, chats } = splitTeamKeys(values)
        agentVisibility.value = agents
        chatPanels.value = chats
      },
    }),
    defaults: {
      sidebarOpen: true,
      sidebarPinned: true,
      sidebarExpanded: true,
      leftPanelCollapsed: false,
      rightPanelCollapsed: false,
      bottomPanelCollapsed: true,
      agentsSidebarVisible: true,
    },
    saved: () => {
      if (navDocData.value === undefined) return undefined
      const navigationDoc = asNavigationDoc(navDocData.value)
      if (!navigationDoc) return null
      const { ui, agentVisibility: agents, chatPanels: chats } = navigationDoc
      return {
        ...(isRecord(ui) ? (ui as SyncedValues) : {}),
        ...(isRecord(agents) ? withTeamKeys(AGENT_PREFIX, agents) : {}),
        ...(isRecord(chats) ? withTeamKeys(CHAT_PREFIX, chats) : {}),
      }
    },
    canWrite: () => navigationDocRef.value !== null,
    write: (changed) => {
      const { ui, agents, chats } = splitTeamKeys(changed)
      return safeSetDoc(
        navigationDocRef.value,
        // An empty map in a merge write would erase the saved one.
        {
          ...(Object.keys(ui).length > 0 ? { ui } : {}),
          ...(Object.keys(agents).length > 0
            ? { agentVisibility: agents }
            : {}),
          ...(Object.keys(chats).length > 0 ? { chatPanels: chats } : {}),
        },
        "layout.navigation.ui.persist"
      )
    },
    source: "layout.navigation.ui.persist",
  })

  return {
    // State
    sidebarOpen,
    sidebarPinned,
    sidebarExpanded,
    leftPanelCollapsed,
    rightPanelCollapsed,
    bottomPanelCollapsed,
    agentsSidebarVisible,
    agentVisibility,
    chatPanels,

    // Actions
    isAgentVisible,
    setAgentVisible,
  }
})
