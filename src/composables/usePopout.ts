/**
 * The shared chat panel remembers its conversation separately from visibility.
 * Selection is kept per team and workspace, and like visibility and docking it
 * follows the user to every device. Hiding, minimizing or handing off a conversation
 * never selects a different one. Only New chat explicitly resets the context.
 */
import { toast } from "@/helpers/toast"
import { useAuthStore } from "@/stores/authStore"
import { useThemeStore } from "@/stores/themeStore"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import { createSharedComposable, useLocalStorage } from "@vueuse/core"
import { storeToRefs } from "pinia"
import { computed, ref, watch } from "vue"

export type ChatPanelSelection =
  | { kind: "ask" }
  | { kind: "session"; sessionId: string; title: string; agentId?: string }
  | { kind: "agent"; agentId: string; title: string }

/** Which chat it is, whatever its title. */
const identityOf = (selection: ChatPanelSelection): string =>
  selection.kind === "session"
    ? `session:${selection.sessionId}`
    : selection.kind === "agent"
      ? `agent:${selection.agentId}`
      : "ask"

export const usePopout = createSharedComposable(() => {
  const themeStore = useThemeStore()
  const { currentUser, currentTeamId, currentWorkspaceId } =
    storeToRefs(useAuthStore())
  const scopeKey = computed(() => {
    const uid = currentUser.value?.uid
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    return uid && teamId && workspaceId
      ? JSON.stringify([uid, teamId, workspaceId])
      : null
  })
  const { chatPanels } = storeToRefs(useUiPreferencesStore())
  const saved = computed(() =>
    scopeKey.value
      ? chatPanels.value[currentTeamId.value ?? ""]?.[
          currentWorkspaceId.value ?? ""
        ]
      : undefined
  )
  const selection = computed<ChatPanelSelection>(() =>
    saved.value
      ? (JSON.parse(saved.value) as ChatPanelSelection)
      : { kind: "ask" }
  )
  const isChatWindowOpen = computed(
    () => !!scopeKey.value && themeStore.themeSettings.rightDockOpen
  )
  const isDocked = computed({
    get: () => themeStore.themeSettings.rightDockPinned,
    set: (value: boolean) => {
      themeStore.themeSettings.rightDockPinned = value
    },
  })
  const isPoppedOutMinimized = useLocalStorage("popout-minimized-state", false)
  const openAiAsk = computed(
    () => isChatWindowOpen.value && selection.value.kind === "ask"
  )
  const isPoppedOut = computed(
    () => isChatWindowOpen.value && selection.value.kind !== "ask"
  )
  const poppedOutSessionId = computed(() =>
    selection.value.kind === "session" ? selection.value.sessionId : null
  )
  const poppedOutAgentId = computed(() =>
    selection.value.kind === "ask" ? null : (selection.value.agentId ?? null)
  )
  const poppedOutTitle = computed(() =>
    selection.value.kind === "ask" ? "" : selection.value.title
  )

  const revision = ref(0)
  const chatContentKey = computed(() => `${scopeKey.value}:${revision.value}`)
  const chatMounted = ref(false)
  watch(
    [scopeKey, isChatWindowOpen],
    ([scope, visible], [previousScope]) => {
      if (scope !== previousScope) chatMounted.value = visible
      else if (visible) chatMounted.value = true
    },
    { immediate: true, flush: "sync" }
  )

  // The chat this device's panel is on. A selection that differs from it was
  // made on another device, so the panel reopens on that chat.
  let shown = identityOf(selection.value)
  // Until a chat picked elsewhere has opened here, failing to find it may only
  // mean its record hasn't arrived. Forgetting it would close it over there.
  const isUnconfirmed = ref(false)
  watch(
    [scopeKey, () => identityOf(selection.value)],
    ([scope, identity], [previousScope]) => {
      if (scope === previousScope && identity === shown) return
      shown = identity
      isUnconfirmed.value = scope === previousScope
      if (scope === previousScope) revision.value++
    },
    { flush: "sync" }
  )

  const setSelection = (next: ChatPanelSelection) => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!scopeKey.value || !teamId || !workspaceId) {
      toast.error("Select a team and workspace before opening a chat.")
      return false
    }
    shown = identityOf(next)
    isUnconfirmed.value = false
    const value = JSON.stringify(next)
    if (value !== saved.value) {
      chatPanels.value = {
        ...chatPanels.value,
        [teamId]: { ...chatPanels.value[teamId], [workspaceId]: value },
      }
    }
    return true
  }

  const showChatWindow = () => {
    if (!scopeKey.value) {
      toast.error("Select a team and workspace before opening a chat.")
      return
    }
    isPoppedOutMinimized.value = false
    themeStore.themeSettings.rightDockOpen = true
  }

  const openChatInPopout = (sessionId: string, title: string) => {
    const changed = poppedOutSessionId.value !== sessionId
    if (!setSelection({ kind: "session", sessionId, title })) return
    if (changed) revision.value++
    showChatWindow()
  }

  const openAgentInPopout = (agentId: string, title: string) => {
    if (poppedOutAgentId.value !== agentId || selection.value.kind === "ask") {
      if (!setSelection({ kind: "agent", agentId, title })) return
      revision.value++
    }
    showChatWindow()
  }

  const startNewChat = () => {
    if (!setSelection({ kind: "ask" })) return
    revision.value++
    showChatWindow()
  }

  // Promoting a newly created chat must not remount its composer or stream.
  const rememberSession = (
    sessionId: string,
    title: string,
    agentId: string | null = poppedOutAgentId.value
  ) => {
    setSelection({
      kind: "session",
      sessionId,
      title,
      ...(agentId ? { agentId } : {}),
    })
  }

  const rememberAgent = (agentId: string | null, title: string) => {
    if (poppedOutSessionId.value) return
    setSelection(agentId ? { kind: "agent", agentId, title } : { kind: "ask" })
  }

  const closeChatWindow = () => {
    themeStore.themeSettings.rightDockOpen = false
  }

  const forgetSession = (sessionId: string) => {
    if (poppedOutSessionId.value !== sessionId) return
    closeChatWindow()
    setSelection({ kind: "ask" })
    revision.value++
  }

  const forgetAgent = (agentId: string) => {
    if (selection.value.kind !== "agent" || selection.value.agentId !== agentId)
      return
    closeChatWindow()
    setSelection({ kind: "ask" })
    revision.value++
  }

  const toggleChatWindow = () => {
    if (
      isChatWindowOpen.value &&
      (isDocked.value || !isPoppedOutMinimized.value)
    ) {
      closeChatWindow()
    } else {
      showChatWindow()
    }
  }

  return {
    selection,
    isUnconfirmed,
    scopeKey,
    chatContentKey,
    chatMounted,
    isDocked,
    openAiAsk,
    isPoppedOut,
    isChatWindowOpen,
    isPoppedOutMinimized,
    poppedOutSessionId,
    poppedOutAgentId,
    poppedOutTitle,
    openChatInPopout,
    openAgentInPopout,
    startNewChat,
    rememberSession,
    rememberAgent,
    forgetSession,
    forgetAgent,
    closeChatWindow,
    toggleChatWindow,
  }
})
