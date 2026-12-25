import type { BotChatContext } from "@/composables/useBotChat"
import { CHAT_DRAFTS_KEY } from "@/helpers/accountStorage"
import { useAuthStore } from "@/stores/authStore"
import { useLocalStorage } from "@vueuse/core"
import { storeToRefs } from "pinia"
import { computed, ref, watch } from "vue"

/**
 * The composer's unsent text, kept per chat on this device: switching chats
 * swaps it, a reload brings it back. An edit of an earlier message borrows the
 * same box, so while one is open nothing is saved.
 */
export function useChatDraft(
  botChat: BotChatContext | undefined,
  onSwitch: () => void
) {
  const { currentUser, currentTeamId, currentWorkspaceId } =
    storeToRefs(useAuthStore())
  const drafts = useLocalStorage<Record<string, string>>(CHAT_DRAFTS_KEY, {})

  // A chat that isn't saved yet is "new", or the item it will be pinned to.
  const chatKey = computed(() => {
    const id = botChat?.sessionId.value
    if (id) return id
    const node = botChat?.pendingPinnedNode.value
    return node ? `${node.scope}:${node.nodeId}` : "new"
  })
  const key = computed(() => {
    const uid = currentUser.value?.uid
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    return uid && teamId && workspaceId
      ? JSON.stringify([uid, teamId, workspaceId, chatKey.value])
      : null
  })

  const saved = () => (key.value ? (drafts.value[key.value] ?? "") : "")
  const save = (at: string, value: string) => {
    const { [at]: _, ...rest } = drafts.value
    drafts.value = value ? { ...rest, [at]: value } : rest
  }

  const text = ref(saved())
  const restoreDraft = () => {
    text.value = saved()
  }

  watch(
    text,
    (value) => {
      if (!key.value || botChat?.editContext.value) return
      if (value !== saved()) save(key.value, value)
    },
    { flush: "sync" }
  )

  watch(
    key,
    (next, previous) => {
      // The unsaved chat on screen just got its id (first send, or the item's
      // existing chat was found), or auth just resolved. It's the same chat to
      // the user, so what they typed meanwhile stays.
      const adopted =
        !!botChat?.sessionId.value &&
        botChat.adoptedSessionId.value === botChat.sessionId.value
      if (botChat) botChat.adoptedSessionId.value = null
      if (next && text.value && (adopted || !previous)) {
        if (previous) save(previous, "")
        save(next, text.value)
        return
      }
      onSwitch()
      restoreDraft()
    },
    { flush: "sync" }
  )

  return { text, restoreDraft }
}
