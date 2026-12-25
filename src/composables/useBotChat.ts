/**
 * useBotChat — orchestrates a Genkit chat session for the active
 * team/workspace with three visibility modes (private / shared / public).
 *
 * The composable owns:
 *   - the local message list (what the UI renders)
 *   - the current `sessionId` (returned by the server on first send,
 *     reused on subsequent sends to resume history)
 *   - two reactive lists for the sidebar:
 *       * `mySessions`     — sessions the user owns (any visibility)
 *       * `sharedSessions` — sessions shared by other team members
 *   - permission derivations: `canEditActive` (who can send to the
 *     active session), `canChangeVisibilityActive` (who can flip its
 *     visibility), and the active session's metadata.
 *   - actions: `sendMessage`, `selectSession`, `startNewSession`,
 *     `setActiveVisibility`.
 *
 * The full per-session message history lives server-side in Firestore at
 * `teams/{teamId}/workspaces/{workspaceId}/botSessions/{sessionId}`.
 * Switching teams or workspaces clears local state because session IDs
 * are scoped to one (team, workspace) pair.
 */

import { useBotSessionActions } from "@/composables/useBotSessionActions"
import { useCloseGuard } from "@/composables/useCloseConfirmation"
import { useCurrentTeamRole } from "@/composables/useCurrentTeamRole"
import {
  branchBotSession,
  findBotSessionByPinnedNode,
  loadBotSession,
  respondToBotInterrupt,
  sendBotMessage,
  stopBotTurn,
  switchBotSessionBranch,
  updateBotSessionSettings,
  updateBotSessionVisibility,
  type BotChatMode,
  type BotChatNodeRef,
  type BotSessionPendingAttachment,
  type BotSessionSettings,
} from "@/composables/useFunctions"
import {
  applyStreamChunk,
  createMessage,
  type BotChatMessage,
  type BotChatRole,
  type BotChatSegment,
  type BotChatStreamEffects,
  type BotChatToolCall,
} from "@/helpers/botChatStream"
import {
  botModelProviders,
  botModels,
  type BotModelEntry,
} from "@/helpers/defaults"
import { toast } from "@/helpers/toast"
import { queryClient } from "@/modules/queryClient"
import { useAgentConfigStore } from "@/stores/agentConfigStore"
import { useAuthStore } from "@/stores/authStore"
import { useBillingStore } from "@/stores/billingStore"
import { useTeamAgentsStore } from "@/stores/teamAgentsStore"
import type {
  IBotAgentModel,
  IBotChatEffort,
  IBotModelProvider,
  IBotSession,
  IBotSessionVisibility,
  ITeamAgent,
} from "@/types/domain"
import type { WorkspaceNodeScope } from "@/types/nodes"
import {
  getErrorMessage,
  hasFirebaseErrorCode,
} from "@/utils/firebase/firebase-errors"
import {
  createBotSessionsQuery,
  createSharedBotSessionsQuery,
  getBotSessionRef,
} from "@/utils/firebase/firebase-helpers"
import {
  useCollectionQuery,
  useDocumentQuery,
} from "@/utils/firebase/firebase-query"
import {
  buildUploadedFileLabel,
  CONNECTION_WRITE_TOOL_NAMES,
  isModelAllowedOnPlan,
  type BotToolPermissionMode,
} from "@lectornaut/shared/domain"
import { genUIActionText, type GenUIAction } from "@lectornaut/shared/genui"
import { until, useDebounceFn, useThrottleFn } from "@vueuse/core"
import { getDoc } from "firebase/firestore"
import { storeToRefs } from "pinia"
import {
  computed,
  nextTick,
  reactive,
  ref,
  watch,
  type InjectionKey,
  type Ref,
} from "vue"

// Re-export so consumers (composer, side panel) only need to import from
// `useBotChat`, not also from `useFunctions` / `@/helpers/botChatStream`.
export type {
  BotChatMessage,
  BotChatMode,
  BotChatNodeRef,
  BotChatRole,
  BotChatSegment,
  BotChatToolCall,
}

/** Cap mirrors `CONTEXT_NODE_MAX` on the server. */
export const BOT_CHAT_MAX_ATTACHED_NODES = 10

/**
 * Static catalog of action-context modes the user can switch between.
 * Mirrors the server-side `MODE_CONFIG` in
 * `functions/src/botAgentConfig.ts` — keep the names in sync. The
 * descriptions here drive the UI affordances (composer dropdown labels
 * and the side-panel explainer); the server owns the actual prompt-suffix
 * behavior. Every tool is available in every mode, so modes differ only
 * in how proactively the assistant replies.
 */
export interface BotChatModeOption {
  value: BotChatMode
  label: string
  shortDescription: string
  longDescription: string
}

export const BOT_CHAT_MODE_OPTIONS: readonly BotChatModeOption[] = [
  {
    value: "auto",
    label: "Auto",
    shortDescription: "Balanced default",
    longDescription:
      "Concise replies. Calls tools only when they directly help.",
  },
  {
    value: "agent",
    label: "Agent",
    shortDescription: "Proactive, tool-heavy",
    longDescription:
      "Calls tools eagerly to gather data and chains them when useful. Replies tend to be longer and narrate what's happening.",
  },
  {
    value: "manual",
    label: "Manual",
    shortDescription: "Conversational, user-led",
    longDescription:
      "Discussion-first: the assistant explains and suggests, and uses tools only when you explicitly ask. Useful when you mostly want feedback.",
  },
] as const

const DEFAULT_BOT_CHAT_MODE: BotChatMode = "auto"

/**
 * Reasoning-effort levels for the composer's Effort slider, in ascending
 * order. Levels are the canonical ordinal scale from
 * `@lectornaut/shared/domain`; the server maps them per provider at
 * dispatch (`buildTurnConfig`). "Default" (null) is not an entry here:
 * the slider adds it as its first stop.
 */
export const BOT_CHAT_EFFORT_LEVELS: readonly IBotChatEffort[] = [
  "low",
  "medium",
  "high",
]

export interface BotChatContext {
  messages: Ref<BotChatMessage[]>
  sessionId: Ref<string | null>
  isSending: Ref<boolean>
  isLoadingSession: Ref<boolean>
  isUpdatingVisibility: Ref<boolean>
  isMutatingSession: Ref<boolean>
  canSend: Ref<boolean>
  /** Active action-context mode used for the next `sendMessage`. */
  mode: Ref<BotChatMode>
  /** Whether tool actions ask first. Per chat, and per member within it. */
  toolPermissionMode: Ref<BotToolPermissionMode>
  /**
   * Apply the user's pick(s) from the chat configuration menu and save them
   * on the chat right away. A new chat is created with them on first send.
   */
  updateSettings: (settings: BotSessionSettings) => void
  /** Convenience: `BOT_CHAT_MODE_OPTIONS` entry matching `mode.value`. */
  activeModeOption: Ref<BotChatModeOption>
  /**
   * Active model id used for the next `sendMessage`. New chats seed
   * from the team's admin default; switching to an existing chat
   * rehydrates from its persisted `lastModel`. The user can swap mid-
   * conversation; the server clamps to the team's current allowlist
   * before applying.
   */
  model: Ref<IBotAgentModel>
  /**
   * Provider-grouped list of currently allowed (provider on AND model
   * on) models the user can pick from. Drives the composer's model
   * picker — re-derived whenever an admin saves new policy. Each group
   * carries its provider id + display name plus the matching catalog
   * entries (badge/description included); groups with zero allowed
   * models are filtered out (so a fully-disabled publisher disappears
   * from the picker entirely).
   */
  availableModelsByProvider: Ref<
    { id: IBotModelProvider; name: string; models: BotModelEntry[] }[]
  >
  /**
   * Reasoning-effort level for the next `sendMessage`, or `null` for the
   * provider default. Existing chats rehydrate from the doc's
   * `lastEffort`, mirroring `model`'s continuity. The composer hides the picker for models without a knob
   * (`BotModelInfo.supportsEffort`) — the server also drops unsupported
   * picks, so a stale value can never fail a turn.
   */
  effort: Ref<IBotChatEffort | null>
  /**
   * Id of the custom agent currently driving this chat, or `null` for
   * the team default persona. A user pick is saved on the session doc by
   * `updateSettings`; `selectAgent()` only preselects, without saving. New chats seed
   * from `null` (default); existing chats rehydrate from the doc's
   * `activeAgentId` field on `selectSession`.
   */
  activeAgentId: Ref<string | null>
  /**
   * The resolved active-agent record, or `null` when none is active
   * or the agent's doc has been hard-deleted. Returns the record
   * even when the agent is disabled or archived so the composer
   * badge can render the agent's name + avatar regardless — the
   * `activeAgentStatus` ref below provides the lifecycle detail.
   */
  activeAgent: Ref<ITeamAgent | null>
  /**
   * Lifecycle status of the currently-selected agent:
   *   `null` (none selected) | "active" | "disabled" | "archived" | "deleted".
   * The composer reads this to render the right status badge. The
   * server is the source of truth for dispatch — this is purely a
   * display affordance derived from the snapshot.
   */
  activeAgentStatus: Ref<"active" | "disabled" | "archived" | "deleted" | null>
  /**
   * Pick a custom agent (or pass `null` to clear back to the team
   * default). Mutation only — the server is told on the next send.
   * Composer badges and sidebar avatar clicks both route through here.
   */
  selectAgent: (agentId: string | null) => void
  mySessions: Ref<IBotSession[]>
  archivedMySessions: Ref<IBotSession[]>
  sharedSessions: Ref<IBotSession[]>
  isLoadingSessions: Ref<boolean>
  activeSession: Ref<IBotSession | null>
  activeVisibility: Ref<IBotSessionVisibility>
  isActiveOwner: Ref<boolean>
  /**
   * In a chat the user does not own: whether they agreed to let their replies
   * use THEIR connected accounts here. Off until they turn it on (per chat,
   * for this app session); the server offers no connection tools without it.
   */
  useMyConnections: Ref<boolean>
  setUseMyConnections: (allow: boolean) => void
  isActiveArchived: Ref<boolean>
  canEditActive: Ref<boolean>
  canChangeVisibilityActive: Ref<boolean>
  canManageActive: Ref<boolean>
  /**
   * Send a turn. `opts.newSessionId` + `opts.pendingAttachments` drive the
   * brand-new-chat single-send upload path: the composer mints a session id,
   * uploads the buffered files' bytes to it, and passes the refs here so the
   * very first message carries them (the server writes the attachment docs).
   * `opts.pendingDriveImports` is the Drive sibling — file ids the server
   * fetches + attaches on this same first turn (no client-side bytes).
   */
  sendMessage: (
    text: string,
    opts?: {
      newSessionId?: string
      pendingAttachments?: BotSessionPendingAttachment[]
      pendingDriveImports?: string[]
      fromSnapshotId?: string
      uiAction?: GenUIAction
      attachmentNames?: string[]
    }
  ) => Promise<boolean>
  /**
   * Fire a generative-UI action (`renderUI` surface): sends a user turn whose
   * text is built from the action, carrying it as `uiAction`.
   */
  sendUIAction: (action: GenUIAction) => Promise<boolean>
  /**
   * Edit-and-resend: send `text` in place of user bubble `messageId`, as a
   * new turn from that bubble's parent snapshot. The old branch stays in the
   * store; the chat moves to the new one.
   */
  editAndResend: (messageId: string, text: string) => Promise<void>
  /**
   * Continue the failed last turn: Genkit re-runs it from its committed tool
   * rounds with no new message, so finished tool calls aren't repeated. Only
   * meaningful when the last bubble is an error reply after tool cards.
   */
  continueFailedTurn: () => Promise<void>
  /**
   * Versions of agent reply `messageId` — its siblings from edits and
   * regenerations of the prompt before it — and which one is shown. Null
   * when there's only one.
   */
  replyVersions: (messageId: string) => { index: number; ids: string[] } | null
  /** Show another version (a sibling id from `replyVersions`). */
  switchVersion: (snapshotId: string) => Promise<boolean>
  /**
   * Where a branch from `messageId` starts, if known: for an agent reply the
   * chat as of that reply; for a user message the chat just BEFORE it (its
   * parent snapshot) — the message itself then comes back as a draft.
   */
  branchPoint: (messageId: string) => string | null
  /**
   * Copy the chat as of `snapshotId` into a new chat and open it. `draft`
   * (a user message being branched) lands in the new chat's composer,
   * editable and unsent.
   */
  branchChat: (snapshotId: string, draft?: string) => Promise<boolean>
  /**
   * Stop the reply in flight. The request closes, the server cancels the
   * turn (Genkit's per-turn abort) and drops it — complete tool rounds, whose
   * side effects already happened, still commit — and the optimistic bubbles
   * roll back.
   */
  stopSending: () => void
  /**
   * Resume a chat that's paused on an interrupt. The `messageId` + `ref`
   * locate the tool segment (so the UI can mutate it in place); `answer` is
   * the user's response, validated server-side per interrupt kind:
   * askQuestion takes `{ answer }` (checked against the tool's
   * outputSchema); the calendar-write confirms take `{ approved }` (stamped
   * onto the tool's restart metadata by the resume flow).
   */
  respondToInterrupt: (args: {
    messageId: string
    ref?: string
    name: string
    answer: { answer: string } | { approved: boolean }
  }) => Promise<void>
  selectSession: (id: string) => Promise<void>
  startNewSession: () => void
  setActiveVisibility: (visibility: IBotSessionVisibility) => Promise<void>
  renameSession: (id: string, title: string) => Promise<boolean>
  archiveSession: (id: string, archived: boolean) => Promise<boolean>
  pinSession: (id: string, pinned: boolean) => Promise<void>
  removeSession: (id: string) => Promise<boolean>
  // ── Attached workspace nodes (context) ──────────────────────────────
  /**
   * Workspace nodes the user has attached to the current session. Sent
   * with every `sendMessage` so the model sees them as ground-truth
   * context for each turn. Persists for the lifetime of the session;
   * cleared by `startNewSession`.
   */
  attachedNodes: Ref<BotChatNodeRef[]>
  /** Capacity gate — disables the "+" button in the UI past the cap. */
  canAttachMoreNodes: Ref<boolean>
  /**
   * Attach a workspace node to this chat session. Idempotent — re-
   * attaching the same `(scope, nodeId)` pair is a no-op. Rejected
   * silently when the session is already at `BOT_CHAT_MAX_ATTACHED_NODES`.
   */
  attachNode: (node: BotChatNodeRef) => void
  /** Detach a previously-attached node. Idempotent on missing refs. */
  detachNode: (node: BotChatNodeRef) => void
  /** Drop every attached node. */
  clearAttachedNodes: () => void
  /**
   * Chat-session attachment ids the user has toggled "include" for sends.
   * Per-turn selectable: sent with every message while selected (the composer
   * shows them as chips so the token cost stays visible). Cleared by
   * `startNewSession`. The uploaded files themselves persist independently
   * (managed via `useSessionAttachmentsState`).
   */
  selectedAttachmentIds: Ref<string[]>
  /** Toggle whether an uploaded attachment is included in sends. Idempotent. */
  toggleAttachmentSelection: (attachmentId: string) => void
  /** Drop every attachment selection (does NOT delete the uploaded files). */
  clearAttachmentSelection: () => void
  /**
   * Files picked on a brand-new chat (no session id yet), held as local
   * previews until the first `sendMessage` stages + attaches them. Shared
   * on the context so both the composer and the Bot inspector's Attachments
   * tab feed the same buffer — uploads work as the first message from either
   * surface. Cleared by `startNewSession` and after the first send commits.
   */
  pendingUploadFiles: Ref<File[]>
  /**
   * Google Drive files picked on a brand-new chat (no session id yet), held as
   * local previews until the first `sendMessage` forwards their ids as
   * `pendingDriveImports` — the server fetches the bytes and attaches them to
   * the first message. The Drive sibling of `pendingUploadFiles`: local bytes
   * can be staged client-side, Drive bytes can't, so only the id rides along.
   * `displayName` is preview-only. Cleared by `startNewSession` + after send.
   */
  pendingDriveImports: Ref<{ fileId: string; displayName: string }[]>
  // ── Per-node sessions (NodeInspectorSidebar Bot tab) ────────────────
  /**
   * Bind this chat to a workspace node:
   *   - Look up an existing session pinned to (scope, nodeId) for the
   *     current user; if found, load it.
   *   - Otherwise start a fresh session with `pinnedNode` set, so the
   *     next `sendMessage` creates the pin server-side.
   * Attached nodes are reset to `[node]` either way, so the node
   * inspector's chat always grounds the model in the inspected file.
   */
  selectOrCreateNodeSession: (node: BotChatNodeRef) => Promise<void>
  /**
   * Force-start a brand-new pinned chat for a node, even when one
   * already exists. Drops local state (messages, sessionId), attaches
   * the node, and stages it as `pendingPinnedNode` so the next
   * `sendMessage` server-creates the new pin. Multiple pinned chats
   * per (user, node) are allowed — the inspector's history list
   * surfaces older ones.
   */
  startNewPinnedNodeSession: (node: BotChatNodeRef) => void
  /**
   * `pinnedNode` is forwarded on the *next* `sendMessage` only when the
   * session is brand new — exposed here so the UI can reflect "this
   * chat is bound to that node" before the first send lands.
   */
  pendingPinnedNode: Ref<BotChatNodeRef | null>
  /**
   * The message the user is replying to (raw text), or `null`. Set by the
   * in-chat "Reply" action (`AiChat`), rendered as a dismissable banner
   * above the composer (`AiChatComposer`), and folded into the next send
   * as a Markdown blockquote — quoted context ahead of the user's reply.
   * Cleared on send, on dismiss, and whenever the active session changes.
   * Lives on the shared context (not a composer-local ref) so the chat
   * view and the composer — sibling components — share it without an
   * event bus.
   */
  replyContext: Ref<string | null>
  /**
   * The user bubble being edited, or `null`. Set by the in-chat "Edit"
   * action (`AiChat`); the composer prefills `text`, shows an "Editing"
   * banner, and sends through `editAndResend`. Same lifecycle as
   * `replyContext`.
   */
  /**
   * One-shot composer prefill: the composer takes the text, focuses, and
   * clears this back to null. Set by `branchChat` for a user-message branch.
   */
  composerDraft: Ref<string | null>
  /**
   * Set just before `sessionId` when the unsaved chat on screen becomes this
   * saved one (vs the user opening another chat). The composer reads it to keep
   * what was typed meanwhile, then clears it.
   */
  adoptedSessionId: Ref<string | null>
  editContext: Ref<{
    messageId: string
    text: string
  } | null>
}

export const BotChatContextKey: InjectionKey<BotChatContext> =
  Symbol("BotChatContext")

const ADMIN_ROLES = new Set(["owner", "admin"])

/**
 * Picks made in a new chat that was left before its first reply created the
 * record, by session id. Shared by every chat surface: the one that made the
 * pick may be gone by the time the record appears.
 */
const heldSettings = new Map<string, BotSessionSettings>()

export interface BotChatOptions {
  /**
   * Keep the chat bound across global team/workspace selection changes.
   *
   * Detached surfaces (standalone bot windows) pin their context at
   * open time: the selection refs they read are backed by SHARED
   * persistence (Firestore prefs docs + IndexedDB auth + localStorage
   * hydration caches), so another window rebooting can make them
   * flicker through null and back. For in-app surfaces a selection
   * change means "this chat's scope is gone — reset"; for a pop-out it
   * is cross-window noise that must not wipe the live chat (agent
   * pick, messages, attachments).
   */
  pinnedContext?: boolean

  /**
   * Pin every session this instance creates as soon as the server mints
   * its id. Used by the chat panel: a quick-ask chat should stick around
   * in the pinned bar rather than get lost in the unpinned history list.
   */
  autoPin?: boolean

  /**
   * Let persistent surfaces discard a session confirmed gone or inaccessible.
   * `removed` is true when the user just deleted it here.
   */
  onSessionUnavailable?: (sessionId: string, removed: boolean) => void
}

export function useBotChat(options?: BotChatOptions): BotChatContext {
  const authStore = useAuthStore()
  const { currentUser, currentTeamId, currentWorkspaceId } =
    storeToRefs(authStore)
  const { currentRole, canManageWorkspaceContent } =
    useCurrentTeamRole(currentTeamId)
  const isTeamAdmin = computed(
    () => !!currentRole.value && ADMIN_ROLES.has(currentRole.value)
  )

  const messages = ref<BotChatMessage[]>([])
  const sessionId = ref<string | null>(null)
  const isSending = ref(false)
  const isLoadingSession = ref(false)
  const isUpdatingVisibility = ref(false)
  const sessionActions = useBotSessionActions()
  const { isMutating: isMutatingSession } = sessionActions

  // ── Attached node context ─────────────────────────────────────────────
  //
  // The user picks nodes from the composer's node-picker sheet (or the
  // inspector Bot tab auto-attaches the current node). These refs flow
  // along on every `sendMessage` and `respondToInterrupt` so the server
  // can re-fetch + inject them into the per-turn system prompt.
  //
  // `pendingPinnedNode` is a one-shot binding sent only on the *next*
  // send while we're still in a no-session state — once the server
  // returns a sessionId, the pin is persisted server-side and this ref
  // becomes irrelevant for subsequent sends.

  const attachedNodes = ref<BotChatNodeRef[]>([])
  const pendingPinnedNode = ref<BotChatNodeRef | null>(null)
  // The message being replied to (raw text). `AiChat` sets it from the
  // context menu; `AiChatComposer` renders the banner, clears it on
  // dismiss, and folds it into the outgoing message as a blockquote. Lives
  // here (not in the composer) so the sibling chat view can reach it via
  // the shared BotChatContext. Persistent (unlike a one-shot prefill), so
  // it's cleared on session switches below.
  const replyContext = ref<string | null>(null)
  const editContext = ref<BotChatContext["editContext"]["value"]>(null)
  const composerDraft = ref<string | null>(null)
  const adoptedSessionId = ref<string | null>(null)
  const adoptSession = (id: string) => {
    if (sessionId.value === id) return
    adoptedSessionId.value = id
    sessionId.value = id
  }

  const canAttachMoreNodes = computed(
    () => attachedNodes.value.length < BOT_CHAT_MAX_ATTACHED_NODES
  )

  const nodeRefMatches = (
    a: BotChatNodeRef,
    b: { scope: WorkspaceNodeScope; nodeId: string }
  ): boolean => a.scope === b.scope && a.nodeId === b.nodeId

  // The list on the chat record, as last seen. Every send replaces that list
  // whole, so local edits are re-applied over the latest one: sending from a
  // stale list would drop what another member attached.
  let savedNodes: BotChatNodeRef[] = []

  const setAttachedNodes = (nodes: BotChatNodeRef[]) => {
    savedNodes = []
    attachedNodes.value = nodes
  }

  const restoreAttachedNodes = (session: IBotSession) => {
    const saved = (session.contextNodes ?? []).map(({ scope, nodeId }) => ({
      scope,
      nodeId,
    }))
    const has = (list: BotChatNodeRef[], node: BotChatNodeRef) =>
      list.some((other) => nodeRefMatches(other, node))
    const local = attachedNodes.value
    const detached = savedNodes.filter((node) => !has(local, node))
    const attached = local.filter(
      (node) => !has(savedNodes, node) && !has(saved, node)
    )
    attachedNodes.value = [
      ...saved.filter((node) => !has(detached, node)),
      ...attached,
    ].slice(0, BOT_CHAT_MAX_ATTACHED_NODES)
    savedNodes = saved
  }

  const attachNode = (node: BotChatNodeRef) => {
    if (!node?.nodeId) return
    if (
      attachedNodes.value.some((existing) => nodeRefMatches(existing, node))
    ) {
      return
    }
    if (attachedNodes.value.length >= BOT_CHAT_MAX_ATTACHED_NODES) {
      toast.error(
        `You can attach up to ${BOT_CHAT_MAX_ATTACHED_NODES} items per chat.`
      )
      return
    }
    attachedNodes.value.push({ scope: node.scope, nodeId: node.nodeId })
  }

  const detachNode = (node: BotChatNodeRef) => {
    attachedNodes.value = attachedNodes.value.filter(
      (existing) => !nodeRefMatches(existing, node)
    )
  }

  const clearAttachedNodes = () => {
    attachedNodes.value = []
  }

  // Per-turn selection of chat-session uploads to include as media. The
  // uploaded files persist (managed by `useSessionAttachmentsState`); this is
  // just which of them ride along on the next send(s). Mirrors `attachedNodes`.
  const selectedAttachmentIds = ref<string[]>([])

  const toggleAttachmentSelection = (attachmentId: string) => {
    if (!attachmentId) return
    const current = selectedAttachmentIds.value
    selectedAttachmentIds.value = current.includes(attachmentId)
      ? current.filter((id) => id !== attachmentId)
      : [...current, attachmentId]
  }

  const clearAttachmentSelection = () => {
    selectedAttachmentIds.value = []
  }

  // Brand-new chat upload buffer (see interface doc). Shared by the composer
  // and the inspector's Attachments tab; staged + sent by the composer's
  // `handleSend` on the first message.
  const pendingUploadFiles = ref<File[]>([])
  // Drive sibling of the above — buffered Drive picks (id + preview name)
  // forwarded as `pendingDriveImports` on the first send.
  const pendingDriveImports = ref<{ fileId: string; displayName: string }[]>([])

  // Both buffers belong to the unsaved chat they were picked in, like the
  // composer's text: opening another chat puts them aside, and coming back
  // brings them back.
  const asideFiles = new Map<
    string,
    [typeof pendingUploadFiles.value, typeof pendingDriveImports.value]
  >()
  watch(
    () => {
      const node = pendingPinnedNode.value
      return JSON.stringify([
        currentUser.value?.uid,
        currentTeamId.value,
        currentWorkspaceId.value,
        sessionId.value ?? (node ? [node.scope, node.nodeId] : "new"),
      ])
    },
    (next, previous) => {
      asideFiles.set(previous, [
        pendingUploadFiles.value,
        pendingDriveImports.value,
      ])
      const [uploads, drive] = asideFiles.get(next) ?? [[], []]
      pendingUploadFiles.value = uploads
      pendingDriveImports.value = drive
    },
    { flush: "sync" }
  )

  // Team-scoped agent config — read directly from the Pinia store so
  // we share state with `SettingsAgents.vue`'s form. An admin saving a
  // new default mode propagates here in the same tick; no manual
  // invalidation or duplicate fetch. We only consume `defaultMode`
  // (to seed the composer + reset on `startNewSession`); the store
  // owns the writes.
  const agentConfigStore = useAgentConfigStore()
  const { config: teamAgentConfig } = storeToRefs(agentConfigStore)
  // Plan tier (shared MODEL_MIN_PLAN). The server's effective config already
  // forces locked models off; this keeps the picker honest before that
  // config has loaded and mirrors the server's per-turn clamp.
  const { effectivePlan: planKey } = storeToRefs(useBillingStore())
  const teamDefaultMode = computed<BotChatMode>(
    () => teamAgentConfig.value.defaultMode ?? DEFAULT_BOT_CHAT_MODE
  )

  // Action-context mode for the next send. The user can flip modes
  // mid-conversation; the pick is saved on the chat (see "Chat settings")
  // and the server applies it to the next turn. Initialized to the team
  // default (admin-configurable in Settings → Agents), then carried across
  // turns. Seeded with whatever `teamDefaultMode` resolves
  // to synchronously (the cached `defaultBotAgentConfig` fallback in
  // `useAgentConfig` makes this non-null from the first read).
  const mode = ref<BotChatMode>(teamDefaultMode.value)
  // Re-seed when the team's defaultMode flips IFF no chat is in progress
  // — i.e. no messages exchanged AND no session pinned. This catches:
  //   - initial async resolution after the team's config doc loads
  //     (the synchronous seed above was based on the local defaults)
  //   - team switches (currentTeamId flips, agent config refetches)
  //   - admin saves a new default while the user is sitting on an empty
  //     composer — still pristine, so it's safe to apply.
  // The condition deliberately doesn't track "user clicked the mode
  // dropdown but hasn't sent yet": admin saves are rare, and racing
  // them against an unsent user pick isn't worth the state machine.
  watch(teamDefaultMode, (next) => {
    if (messages.value.length === 0 && sessionId.value === null) {
      mode.value = next
    }
  })
  const activeModeOption = computed<BotChatModeOption>(
    () =>
      BOT_CHAT_MODE_OPTIONS.find((o) => o.value === mode.value) ??
      BOT_CHAT_MODE_OPTIONS[0]
  )

  // ── Model selection ───────────────────────────────────────────────────
  //
  // Mirrors the mode pattern almost exactly: plain ref seeded from the
  // team's admin-configured default, forwarded on every send/respond,
  // re-seeded when (a) the team's default flips while the session is
  // pristine, (b) the team's allowlist tightens such that the current
  // pick is no longer allowed, or (c) the user opens an existing chat
  // — in which case we rehydrate from the session's persisted
  // `lastModel` for continuity. Persistence makes the picker behave like "this chat is
  // pinned to a model unless you explicitly change it", which is what
  // users expect for a setting that has real performance/cost impact.

  const teamDefaultModel = computed<IBotAgentModel>(
    () => teamAgentConfig.value.model
  )

  /**
   * Currently allowed (provider on AND model on) models, grouped by
   * provider for the composer's `<Select>`. `!== false` treats missing
   * toggles as enabled, matching the server's normalize-on-read behavior
   * — a brand-new model id that lands client-side before a team has saved
   * an updated config doc still shows up rather than disappearing.
   *
   * Provider iteration order is taken from `botModelProviders` (the
   * canonical display order); a provider with zero allowed models drops
   * out of the picker entirely so a fully-disabled publisher doesn't
   * leave an empty group.
   */
  const availableModelsByProvider = computed(() => {
    const cfg = teamAgentConfig.value
    return botModelProviders
      .filter((provider) => cfg.providers[provider.id] !== false)
      .map((provider) => ({
        id: provider.id,
        name: provider.name,
        models: botModels.filter(
          (model) =>
            model.provider === provider.id &&
            cfg.models[model.id] !== false &&
            isModelAllowedOnPlan(model.id, planKey.value)
        ) as BotModelEntry[],
      }))
      .filter((group) => group.models.length > 0)
  })

  /** Flat helper used by the in-allowlist check below. */
  const isModelAvailable = (id: IBotAgentModel | string): boolean =>
    availableModelsByProvider.value.some((group) =>
      group.models.some((model) => model.id === id)
    )

  // Initial seed picks the team default. `useAgentConfig` provides a
  // synchronous fallback to `defaultBotAgentConfig.model` until the
  // team's config doc lands, so this never reads `undefined`.
  const model = ref<IBotAgentModel>(teamDefaultModel.value)

  // Per-turn reasoning-effort pick; null = provider default. No team-level
  // default exists (unlike mode/model), so new chats always start at null.
  const effort = ref<IBotChatEffort | null>(null)

  // Whether tool actions ask first. No team-level default either; every chat
  // starts at "ask" so an "allow" never carries over to another chat.
  const toolPermissionMode = ref<BotToolPermissionMode>("ask")

  // Re-seed when the team's default flips IFF the session is pristine
  // (no messages exchanged AND no session pinned). Mirrors the mode
  // watcher's invariants — admin saves are rare, and racing them
  // against an unsent user pick isn't worth the state machine.
  watch(teamDefaultModel, (next) => {
    if (messages.value.length === 0 && sessionId.value === null) {
      model.value = next
    }
  })

  // Safety net: if an admin tightens the allowlist (disables a provider
  // or unchecks a model) such that the currently-selected model is no
  // longer allowed, fall back to the team default. The server applies
  // the same clamp on every send, so without this the picker would show
  // a "stuck" selection that silently maps to a different model on the
  // wire. Re-seeding here keeps the UI honest. Skipped when the team
  // default itself is missing from `availableModels` (impossible in
  // practice — the admin form enforces at least one available model —
  // but defensive anyway).
  watch(availableModelsByProvider, () => {
    if (!isModelAvailable(model.value)) {
      const fallback = isModelAvailable(teamDefaultModel.value)
        ? teamDefaultModel.value
        : availableModelsByProvider.value[0]?.models[0]?.id
      if (fallback) model.value = fallback
    }
  })

  // ── Active custom agent (multi-agent persona swap) ───────────────────
  //
  // `activeAgentId` is what the next `sendMessage` runs as. The composer's
  // pick is saved on the session doc (see "Chat settings"); `selectAgent`
  // only preselects one for a chat about to be opened. New chats start
  // with `null` (team default); existing chats rehydrate from the doc
  // on `selectSession`. The server's `resolveActiveAgent` decides what
  // actually dispatches — including silently falling back to the
  // default when the id points to a since-archived agent.
  //
  // We expose `activeAgent` as a computed lookup against the live agents
  // store so the badge in the composer always reflects the current
  // record (name + avatar seed). When the resolved agent is missing or
  // archived, this is `null` — the UI treats that identically to "no
  // agent selected" so a stale id never paints a broken badge.
  const teamAgentsStore = useTeamAgentsStore()
  // `allAgents` = built-ins + every custom (incl. disabled/archived).
  // Using the customs-only `agents` ref here would misclassify a
  // built-in selection as "deleted" because the lookup would miss.
  const { allAgents: allTeamAgents } = storeToRefs(teamAgentsStore)
  const activeAgentId = ref<string | null>(null)

  /**
   * Resolved record for the currently-selected agent — looks in the
   * FULL list, not just selectable, so the composer badge can still
   * render the agent's name + avatar even when it's disabled or
   * archived. `null` only when no agent is selected OR the id points
   * to a hard-deleted doc (the record is genuinely gone).
   *
   * The `activeAgentStatus` ref below carries the lifecycle detail
   * the badge needs to label what the user is looking at.
   */
  const activeAgent = computed<ITeamAgent | null>(() => {
    const id = activeAgentId.value
    if (!id) return null
    return allTeamAgents.value.find((agent) => agent.id === id) ?? null
  })

  /**
   * Lifecycle status of the currently-selected agent. Drives the
   * badge sub-label in the composer:
   *   - `null`     — no agent selected (default persona).
   *   - "active"   — selected agent is enabled + non-archived.
   *                  Render plain (no status sub-label).
   *   - "disabled" — admin disabled the agent. Dispatch falls back
   *                  to default; badge gains "(Disabled)".
   *   - "archived" — agent is deprecated. Dispatch STILL uses it
   *                  (existing chats keep running); badge gains
   *                  "(Archived)" to signal the deprecation.
   *   - "deleted"  — agent doc is gone (hard-deleted). Dispatch
   *                  falls back to default; badge shows "(Deleted)"
   *                  without an agent name (the record is missing).
   *
   * Disabled wins over archived when both apply — the stronger gate
   * is the one the user needs to see.
   */
  const activeAgentStatus = computed<
    "active" | "disabled" | "archived" | "deleted" | null
  >(() => {
    const id = activeAgentId.value
    if (!id) return null
    const match = allTeamAgents.value.find((agent) => agent.id === id)
    if (!match) return "deleted"
    if (match.enabled === false) return "disabled"
    if (match.archivedAt) return "archived"
    return "active"
  })

  const selectAgent = (agentId: string | null): void => {
    // Normalize empty strings to null so consumers don't have to.
    activeAgentId.value = agentId && agentId.length > 0 ? agentId : null
  }

  // Cancellation handle for the in-flight `sendBotMessage.stream(...)`.
  // Aborted whenever the user switches to a different session, starts a
  // new chat, or the composable's scope is disposed (page unmount). This
  // prevents zombie streams from billing tokens after the user has moved
  // on, and keeps the local message list in sync with what's visible.
  let inflightController: AbortController | null = null
  let liveFrom = -1
  useCloseGuard(() => inflightController !== null)
  // `liveFrom` is declared with the live mirror below; a switch-away abort
  // drops it so the aborted send's final post can't mirror the NEXT chat's
  // messages. Stop keeps it, so receivers see the rollback.
  const abortInflightSend = (keepLive = false) => {
    if (inflightController) {
      inflightController.abort()
      inflightController = null
      if (!keepLive) liveFrom = -1
    }
  }

  // The Stop button: drop the stream here AND tell the server, since a
  // client disconnect doesn't reliably reach the function. Best-effort — a
  // turn that already finished just ignores it.
  const stopSending = () => {
    if (!inflightController) return
    abortInflightSend(true)
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const id = sessionId.value
    if (!teamId || !workspaceId || !id) return
    stopBotTurn({ teamId, workspaceId, sessionId: id }).catch((error) =>
      console.error("[useBotChat] stopBotTurn failed:", error)
    )
  }

  const isArchived = (s: IBotSession) => !!s.archivedAt

  // ── Sessions list: own + shared-by-others ──────────────────────────────────

  const mySessionsQueryRef = computed(() => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const uid = currentUser.value?.uid
    if (!teamId || !workspaceId || !uid) return null
    return createBotSessionsQuery(teamId, workspaceId, uid)
  })
  const mySessionsQuery = useCollectionQuery<IBotSession>(() => {
    const activeQuery = mySessionsQueryRef.value
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const uid = currentUser.value?.uid
    return activeQuery && teamId && workspaceId && uid
      ? {
          query: activeQuery,
          path: `teams/${teamId}/workspaces/${workspaceId}/botSessions`,
          params: { ownerUid: uid },
        }
      : null
  })
  const allMySessions = computed(() => mySessionsQuery.data.value ?? [])
  // Active (non-archived) sessions — what the main "Your chats" list shows.
  const mySessions = computed(() =>
    allMySessions.value.filter((s) => !isArchived(s))
  )
  const archivedMySessions = computed(() =>
    allMySessions.value.filter(isArchived)
  )

  const sharedSessionsQueryRef = computed(() => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) return null
    return createSharedBotSessionsQuery(teamId, workspaceId)
  })
  const sharedSessionsQuery = useCollectionQuery<IBotSession>(() => {
    const activeQuery = sharedSessionsQueryRef.value
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    return activeQuery && teamId && workspaceId
      ? {
          query: activeQuery,
          path: `teams/${teamId}/workspaces/${workspaceId}/botSessions`,
          params: { visibility: "shared" },
        }
      : null
  })
  const sharedSessions = computed(() => {
    const uid = currentUser.value?.uid
    const all = sharedSessionsQuery.data.value ?? []
    // Exclude my own shared sessions (they live in `mySessions` already)
    // and archived sessions (their owners moved them out of view).
    return all.filter(
      (s) => (uid ? s.ownerUid !== uid : true) && !isArchived(s)
    )
  })

  const isLoadingSessions = computed(
    () => mySessionsQuery.isLoading.value || sharedSessionsQuery.isLoading.value
  )

  // ── Real-time subscription to the active session ──────────────────────────
  //
  // Binds to the active chat RECORD. The transcript isn't on it: the record
  // names the conversation snapshot it shows (`headSnapshotId`), and
  // `loadBotSession` reads that snapshot. Whenever the head moves — this
  // user's turn, or another member's in a shared chat — and nothing is
  // streaming, reload the transcript. A head that moved mid-send is caught
  // when `isSending` flips back, which also swaps the streamed bubbles for
  // the server's (carrying the parent snapshot ids edit/regenerate need).

  const activeSessionDocRef = computed(() => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const id = sessionId.value
    if (!teamId || !workspaceId || !id) return null
    return getBotSessionRef(teamId, workspaceId, id)
  })

  const activeSessionQuery = useDocumentQuery<IBotSession>(activeSessionDocRef)

  /** The head the local transcript was last loaded from. */
  const loadedHeadSnapshotId = ref<string | null>(null)

  // Transcripts live in the shared query cache (outside the persisted
  // `"firestore"` namespace, so memory-only), so re-opening a chat paints it
  // in the same frame instead of a spinner + network round trip. Freshness is
  // owned by the head watcher below, not by `staleTime`: the cached
  // `headSnapshotId` is compared against the live record, and a moved head
  // reloads. Unvisited entries are evicted by the default `gcTime`.
  type Transcript = Awaited<ReturnType<typeof loadBotSession>>["data"]
  const transcriptKey = (id: string) => ["botTranscript", id] as const
  const cachedTranscript = (id: string) =>
    queryClient.getQueryData<Transcript>(transcriptKey(id))
  const fetchTranscript = (args: Parameters<typeof loadBotSession>[0]) =>
    queryClient.fetchQuery({
      queryKey: transcriptKey(args.sessionId),
      queryFn: async () => (await loadBotSession(args)).data,
      staleTime: 0,
    })
  let transcriptLoad = 0
  const reloadTranscript = async () => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const id = sessionId.value
    if (!teamId || !workspaceId || !id) return
    const token = ++transcriptLoad
    try {
      const data = await fetchTranscript({
        teamId,
        workspaceId,
        sessionId: id,
      })
      // Drop a stale answer: a newer load, a switched chat, or a send that
      // started meanwhile (its streaming bubbles win until it settles).
      if (token !== transcriptLoad || sessionId.value !== id) return
      if (isSending.value) return
      // Same chat, same turns: carry each bubble's id over by position so
      // the `:key`ed rows patch in place. Fresh `createMessage` ids would
      // remount every row, and the chat scroller reads a full remount as
      // "all turns are new" and jumps to the first user turn.
      const current = messages.value
      messages.value = data.messages.map((m, i) => {
        const message = createMessage(m)
        const previous = current[i]
        if (previous?.role === message.role) message.id = previous.id
        return message
      })
      loadedHeadSnapshotId.value = data.headSnapshotId
    } catch (error) {
      console.error("[useBotChat] transcript reload failed:", error)
    }
  }
  watch(
    [() => activeSessionQuery.data.value?.headSnapshotId, isSending],
    ([head, sending]) => {
      if (!head || sending || head === loadedHeadSnapshotId.value) return
      void reloadTranscript()
    }
  )

  // ── Active session derivations ─────────────────────────────────────────────

  const listedSession = (id: string): IBotSession | undefined =>
    allMySessions.value.find((s) => s.id === id) ??
    sharedSessionsQuery.data.value?.find((s) => s.id === id)

  const activeSession = computed<IBotSession | null>(() =>
    sessionId.value ? (listedSession(sessionId.value) ?? null) : null
  )

  // Reactive access loss: when `activeSession` flips from a real value
  // back to null while `sessionId` is still set, the user has lost
  // their handle on the chat — either an owner just tightened a shared
  // chat to private (it disappears from `sharedSessions`) or another
  // admin deleted it (it disappears from both lists). The
  // `sharedSessions` query (`where("visibility", "==", "shared")`)
  // updates in real time via Firestore, so this fires the moment the
  // owner's write commits — no doc-subscription error path needed.
  //
  // Owners stay put: the session never leaves `mySessions` (which
  // filters by `ownerUid`, not visibility), so their `activeSession`
  // never goes null on a visibility flip. Initial loads (`null → session`)
  // don't match the `prev && !next` gate either.
  watch(activeSession, (next, prev) => {
    // Scope mid-flicker: team/workspace can pass through null when
    // another window reboots shared persistence (main-window refresh
    // vs. a pinned bot pop-out). That re-keys the source lists to
    // empty without meaning "access revoked" — skip, and let the
    // lists repopulate when the scope settles. Real revocations
    // happen under a stable scope and still reset below.
    if (
      !currentTeamId.value ||
      !currentWorkspaceId.value ||
      isLoadingSessions.value ||
      isLoadingSession.value
    )
      return
    if (sessionId.value && prev && !next) {
      const unavailableId = sessionId.value
      startNewSession()
      toast.error("This chat is no longer available.")
      options?.onSessionUnavailable?.(unavailableId, false)
    }
  })

  // Snapshot-driven active-agent resync.
  //
  // ── Chat settings (mode, model, effort, agent, tool permission) ───────────
  //
  // Saved on the chat record the moment the user picks them. A pick shows
  // immediately and lives in `unsavedSettings` until its save is sent, then in
  // `savesInFlight` until the server confirms, so a snapshot landing meanwhile
  // can't undo it. Only `updateSettings` saves: programmatic changes (team
  // defaults, URL preselection, allowlist fallbacks) set the refs directly.

  let unsavedSettings: BotSessionSettings = {}
  let saveQueue: Promise<void> = Promise.resolve()
  const savesInFlight = new Set<{
    sessionId: string
    settings: BotSessionSettings
  }>()

  const sendSettings = (id: string, settings: BotSessionSettings): boolean => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) return false
    const save = { sessionId: id, settings }
    savesInFlight.add(save)
    // One at a time, so the last pick is the one that sticks.
    saveQueue = saveQueue.then(async () => {
      try {
        await updateBotSessionSettings({
          teamId,
          workspaceId,
          sessionId: id,
          ...save.settings,
        })
      } catch (error) {
        console.error("[useBotChat] updateBotSessionSettings failed:", error)
        // Keep the pick: it still applies to the next message, which retries.
        if (sessionId.value === id) {
          unsavedSettings = { ...save.settings, ...unsavedSettings }
        }
        toast.error("Couldn't save chat settings.")
      } finally {
        savesInFlight.delete(save)
      }
    })
    return true
  }

  const saveSettings = () => {
    const id = sessionId.value
    if (!id || !canEditActive.value) return
    // A new chat has no record until its first reply commits. Hold the picks;
    // the record watcher below saves them once it appears.
    if (activeSessionQuery.data.value?.id !== id) return
    if (Object.keys(unsavedSettings).length === 0) return

    if (sendSettings(id, unsavedSettings)) unsavedSettings = {}
  }
  // Dragging the effort slider passes through several levels; save the last.
  const saveSettingsSoon = useDebounceFn(saveSettings, 250)

  const showSettings = (settings: BotSessionSettings) => {
    if (settings.mode) mode.value = settings.mode
    if (settings.model) model.value = settings.model
    if (settings.effort !== undefined) effort.value = settings.effort
    if (settings.activeAgentId !== undefined) {
      activeAgentId.value = settings.activeAgentId
    }
    if (settings.toolPermissionMode) {
      toolPermissionMode.value = settings.toolPermissionMode
    }
  }

  const updateSettings = (settings: BotSessionSettings) => {
    showSettings(settings)
    unsavedSettings = { ...unsavedSettings, ...settings }
    void saveSettingsSoon()
  }

  /** Call before `sessionId` changes: picks belong to the chat being left. */
  const leaveSettings = () => {
    saveSettings()
    const id = sessionId.value
    if (
      id &&
      activeSessionQuery.data.value?.id !== id &&
      Object.keys(unsavedSettings).length > 0
    ) {
      heldSettings.set(id, { ...heldSettings.get(id), ...unsavedSettings })
      // The chat list can have the record before the chat itself does.
      if (allMySessions.value.some((s) => s.id === id)) saveHeldSettings(id)
    }
    unsavedSettings = {}
  }

  /** Save the picks held for a chat, now that its record exists. */
  const saveHeldSettings = (id: string) => {
    const held = heldSettings.get(id)
    if (held && sendSettings(id, held)) heldSettings.delete(id)
  }
  watch(
    allMySessions,
    (sessions) => sessions.forEach((session) => saveHeldSettings(session.id)),
    { immediate: true }
  )

  /** A new chat starts from the team's defaults, asking before tool actions. */
  const resetSettings = () =>
    showSettings({
      mode: teamDefaultMode.value,
      model: teamDefaultModel.value,
      effort: null,
      activeAgentId: null,
      toolPermissionMode: "ask",
    })

  const restoreSettings = (session: IBotSession) => {
    saveHeldSettings(session.id)
    const uid = currentUser.value?.uid
    const saved: BotSessionSettings = {
      mode: session.lastMode ?? teamDefaultMode.value,
      // An admin may have disabled the model since; the server clamps too.
      model:
        session.lastModel && isModelAvailable(session.lastModel)
          ? session.lastModel
          : teamDefaultModel.value,
      effort: session.lastEffort ?? null,
      // Kept even when the agent was archived since: restoring it re-binds
      // the chat, and the server falls back to the default meanwhile.
      activeAgentId: session.activeAgentId ?? null,
      // Each member's own choice: tools act through the sender's accounts.
      toolPermissionMode: (uid && session.toolPermissionModes?.[uid]) || "ask",
    }
    for (const save of savesInFlight) {
      if (save.sessionId === session.id) Object.assign(saved, save.settings)
    }
    showSettings({ ...saved, ...unsavedSettings })
  }

  // Follow the record: a pick or attachment made in another window or by
  // another member, and `transferToAgent` handing the chat to another agent
  // mid-turn. The available models are a
  // source because the team's config and plan can land after the record does.
  //
  // No snapshot is NOT "no settings": the subscription re-keys through
  // undefined while the scope flickers or before the first snapshot lands.
  watch(
    [() => activeSessionQuery.data.value, availableModelsByProvider],
    ([session]) => {
      if (!session || session.id !== sessionId.value) return
      restoreSettings(session)
      restoreAttachedNodes(session)
      saveSettings()
    }
  )
  onScopeDispose(leaveSettings)

  /**
   * The record of a chat about to be opened: from the lists when it's there,
   * else (cold load, archived or unlisted) read directly. A chat must not
   * become sendable before its attachments are known; see `savedNodes`.
   */
  const loadRecord = async (
    teamId: string,
    workspaceId: string,
    id: string
  ): Promise<IBotSession | undefined> =>
    listedSession(id) ??
    (await getDoc(getBotSessionRef(teamId, workspaceId, id))).data()

  const activeVisibility = computed<IBotSessionVisibility>(
    () => activeSession.value?.visibility ?? "private"
  )

  const isActiveOwner = computed(() => {
    const uid = currentUser.value?.uid
    const session = activeSession.value
    // A new chat (no session row yet) is owned by the current user.
    if (!session) return !!uid
    return !!uid && session.ownerUid === uid
  })

  const connectionConsent = reactive<Record<string, boolean>>({})
  const useMyConnections = computed(
    () => !!sessionId.value && connectionConsent[sessionId.value] === true
  )
  const setUseMyConnections = (allow: boolean) => {
    if (sessionId.value) connectionConsent[sessionId.value] = allow
  }
  // Only sent where it matters; the server ignores it in the user's own chats.
  const connectionConsentParam = () =>
    !isActiveOwner.value && useMyConnections.value
      ? { useMyConnections: true }
      : {}

  const isActiveArchived = computed(
    () => !!activeSession.value && isArchived(activeSession.value)
  )

  const canEditActive = computed(() => {
    if (!sessionId.value) return true // new chat — anyone with team+workspace can start
    if (isActiveArchived.value) return false // archived sessions are read-only
    if (isActiveOwner.value) return true
    // Shared chats are collaborative: any full member (owner/admin/member)
    // can post into them. Guests — who lack MANAGE_WORKSPACE_CONTENT —
    // remain read-only. Renaming/archiving stay owner-or-admin and
    // visibility owner-only (`canManageActive` / `canChangeVisibilityActive`).
    return (
      activeVisibility.value === "shared" && canManageWorkspaceContent.value
    )
  })

  // Owner only: an admin reads a private chat through the logged admin view,
  // never by sharing it (the server enforces the same rule).
  const canChangeVisibilityActive = computed(
    () => !!sessionId.value && isActiveOwner.value
  )

  /** Owner OR team admin can rename, archive, delete. */
  const canManageActive = computed(() => {
    if (!sessionId.value) return false
    return isActiveOwner.value || isTeamAdmin.value
  })

  const canSend = computed(
    () =>
      !isSending.value &&
      !!currentTeamId.value &&
      !!currentWorkspaceId.value &&
      canEditActive.value
  )

  // ── Actions ────────────────────────────────────────────────────────────────

  const startNewSession = () => {
    abortInflightSend()
    leaveSettings()
    sessionId.value = null
    messages.value = []
    // Attached context is a per-session concept: a fresh chat shouldn't
    // inherit the previous one's attached files. The composer's chip
    // list updates automatically through the ref. `pendingPinnedNode`
    // is also cleared so a stale node-tab binding can't leak into an
    // unrelated new chat.
    setAttachedNodes([])
    // The per-turn attachment selection is per-session too — clear it (the
    // uploads were scoped to the old session and don't apply to a new chat).
    selectedAttachmentIds.value = []
    pendingPinnedNode.value = null
    // Settings belong to the chat just left. Sidebar-launched chats that want
    // an agent preselected call `selectAgent(id)` right after this.
    resetSettings()
    // A pending reply is scoped to the abandoned draft — drop it so the
    // banner doesn't linger into an unrelated new chat.
    replyContext.value = null
    editContext.value = null
  }

  /**
   * Bind this composable to a node-pinned chat. If a session already
   * exists for the (current user, node) pair, load it. Otherwise reset
   * to a fresh-session state with the node staged as the pending pin so
   * the first send creates the pin server-side. Either way, the node
   * is also added to `attachedNodes` so the model sees it as context
   * for every turn in this chat.
   */
  const selectOrCreateNodeSession = async (
    node: BotChatNodeRef
  ): Promise<void> => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) return
    if (!node?.nodeId) return

    abortInflightSend()

    // Synchronous-first state: attach the inspected node immediately,
    // and reset the local message list / pending pin so the inspector
    // never shows stale chips or messages from a previously-selected
    // node while the find/load below is in flight. If the find call
    // resolves to an existing session we'll overwrite `sessionId` +
    // `messages`; if it fails (offline, backend not deployed, etc.)
    // the chip + empty-chat state still reflects the user's selection
    // and a fresh send will still create the pin via `pendingPinnedNode`.
    setAttachedNodes([{ scope: node.scope, nodeId: node.nodeId }])
    leaveSettings()
    sessionId.value = null
    messages.value = []
    resetSettings()
    pendingPinnedNode.value = { scope: node.scope, nodeId: node.nodeId }

    isLoadingSession.value = true
    try {
      const { data } = await findBotSessionByPinnedNode({
        teamId,
        workspaceId,
        scope: node.scope,
        nodeId: node.nodeId,
      })

      // Bail out if the user picked a different node while we were
      // waiting — the later watcher invocation has already set its own
      // synchronous state, and writing back stale values here would
      // briefly flash the previous node's chat into view.
      const stillCurrent =
        attachedNodes.value.length === 1 &&
        attachedNodes.value[0]?.scope === node.scope &&
        attachedNodes.value[0]?.nodeId === node.nodeId
      if (!stillCurrent) return

      if (data.sessionId) {
        // Existing pinned chat — load its history. The pin was
        // persisted server-side at creation time, so we don't need to
        // forward `pendingPinnedNode` on the next send.
        const [loaded, session] = await Promise.all([
          fetchTranscript({ teamId, workspaceId, sessionId: data.sessionId }),
          loadRecord(teamId, workspaceId, data.sessionId),
        ])
        // Re-check after the second await for the same reason.
        const stillCurrentAfterLoad =
          attachedNodes.value.length === 1 &&
          attachedNodes.value[0]?.scope === node.scope &&
          attachedNodes.value[0]?.nodeId === node.nodeId
        if (!stillCurrentAfterLoad) return

        adoptSession(loaded.sessionId)
        messages.value = loaded.messages.map(createMessage)
        loadedHeadSnapshotId.value = loaded.headSnapshotId
        if (session) {
          // Keeps the inspected node attached on top of the saved ones.
          restoreAttachedNodes(session)
          restoreSettings(session)
        }
        pendingPinnedNode.value = null
      }
      // else: no existing session — leave the synchronous state alone
      // (sessionId null, messages empty, pendingPinnedNode set).
    } catch (error) {
      console.error("[useBotChat] selectOrCreateNodeSession failed:", error)
      toast.error("Failed to open chat for this item.")
    } finally {
      isLoadingSession.value = false
    }
  }

  /**
   * Force a fresh pinned chat for the given node. Unlike
   * `selectOrCreateNodeSession` (which resumes if a pinned session
   * already exists), this always resets to a new-session state with
   * the node staged as the pending pin — the next `sendMessage` will
   * create another pinned-node entry server-side. Used by the
   * inspector's "new chat" button so each click spawns a new chat
   * while preserving older ones in history.
   */
  const startNewPinnedNodeSession = (node: BotChatNodeRef) => {
    if (!node?.nodeId) return
    abortInflightSend()
    leaveSettings()
    sessionId.value = null
    messages.value = []
    resetSettings()
    setAttachedNodes([{ scope: node.scope, nodeId: node.nodeId }])
    pendingPinnedNode.value = { scope: node.scope, nodeId: node.nodeId }
  }

  // Page unmount / composable teardown — kill any active stream so we
  // stop incurring model tokens for a chat the user has navigated away
  // from. Called automatically when the consuming component is unmounted.
  onScopeDispose(abortInflightSend)

  // Genkit session IDs are scoped server-side to (teamId, workspaceId).
  // Switching either invalidates the local session — start fresh.
  // Only an ESTABLISHED id changing counts as a switch. Cold-boot
  // hydration (null → first value, possibly one field per tick) is not
  // one: state is still pristine, and standalone surfaces like the
  // bot pop-out eagerly `selectAgent()` before auth resolves —
  // resetting on hydration ticks would clobber that pre-selection
  // back to the default persona.
  //
  // Pinned contexts (see `BotChatOptions.pinnedContext`) skip the reset
  // entirely: a detached window's selection refs can flicker when the
  // MAIN window reboots (shared persistence), and no selection change
  // should tear down a pop-out's live chat.
  if (!options?.pinnedContext) {
    watch(
      [currentTeamId, currentWorkspaceId],
      ([teamId, workspaceId], [previousTeamId, previousWorkspaceId]) => {
        const teamSwitched = !!previousTeamId && teamId !== previousTeamId
        const workspaceSwitched =
          !!previousWorkspaceId && workspaceId !== previousWorkspaceId
        if (teamSwitched || workspaceSwitched) startNewSession()
      }
    )
  }

  // Apply the out-of-band effects a streamed chunk implied (see
  // `applyStreamChunk` in `@/helpers/botChatStream`) to our reactive refs.
  // Shared by both `sendMessage` (new turn) and `respondToInterrupt`
  // (resumed turn): the pure reducer mutates the agent message in place and
  // reports `sessionId` / `agentTransfer` as facts — we own the refs, so
  // the "write only if changed" guards live here.
  //
  //   - `sessionId`: the server pins it on the first chunk of a brand-new
  //     chat; flip it early so the chat is linkable before the reply
  //     finishes streaming.
  //   - `agentTransfer`: a `transferToAgent` tool call pivots the composer
  //     badge optimistically — ~100–400ms before the post-turn
  //     `SessionStore.save` + snapshot would confirm it. The doc-level
  //     watcher then either no-ops (its equality guard) or, in the rare
  //     case the server's `availableTransferAgentIds` allowlist rejected
  //     the target, corrects our guess.
  // ── Live mirror across windows ────────────────────────────────────────────
  //
  // The stream reaches only the window that sent the turn; every other
  // surface on the same chat (AiAsk sidebar, pop-out, /bot page) would wait
  // for the head to move. The sender posts its live tail (messages from
  // `liveFrom` on) to a BroadcastChannel, which reaches every other
  // `useBotChat` instance on this origin, same window or not. Receivers
  // mirror it in place (same id → Object.assign, so the renderer's parse
  // cache keeps its object); the head watcher's reload then swaps in the
  // server transcript as usual. The final post after a rollback carries the
  // rolled-back tail, so receivers drop the failed bubbles too.
  // ponytail: same-device only; other members/devices still update on commit.
  // Upgrade path: throttled partial writes on the session record.
  type LivePacket = {
    sessionId: string
    from: number
    messages: BotChatMessage[]
  }
  const liveChannel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel("bot-chat-live")
  const postLive = () => {
    const id = sessionId.value
    if (!liveChannel || !id || liveFrom < 0) return
    liveChannel.postMessage({
      sessionId: id,
      from: liveFrom,
      // JSON round trip: reactive proxies can't be structured-cloned.
      messages: JSON.parse(JSON.stringify(messages.value.slice(liveFrom))),
    } satisfies LivePacket)
  }
  const postLiveThrottled = useThrottleFn(postLive, 100, true)
  const endLive = () => {
    postLive()
    liveFrom = -1
  }
  liveChannel?.addEventListener(
    "message",
    ({ data }: MessageEvent<LivePacket>) => {
      if (data.sessionId !== sessionId.value || isSending.value) return
      const list = messages.value
      // Behind the sender's base transcript — the head reload catches up.
      if (data.from > list.length) return
      list.splice(data.from + data.messages.length)
      data.messages.forEach((m, i) => {
        const existing = list[data.from + i]
        if (existing?.id === m.id) Object.assign(existing, m)
        else list.splice(data.from + i, 1, m)
      })
    }
  )
  onScopeDispose(() => liveChannel?.close())

  const applyStreamEffects = (effects: BotChatStreamEffects) => {
    postLiveThrottled()
    if (effects.sessionId && effects.sessionId !== sessionId.value) {
      adoptSession(effects.sessionId)
    }
    if (
      effects.agentTransfer &&
      activeAgentId.value !== effects.agentTransfer.agentId
    ) {
      activeAgentId.value = effects.agentTransfer.agentId
    }
  }

  const sendMessage = async (
    text: string,
    opts?: {
      newSessionId?: string
      pendingAttachments?: BotSessionPendingAttachment[]
      pendingDriveImports?: string[]
      fromSnapshotId?: string
      uiAction?: GenUIAction
      /** Names of the files sent this turn, for the optimistic bubble. */
      attachmentNames?: string[]
    }
  ): Promise<boolean> => {
    const trimmed = text.trim()
    // The server stores each file as an `[Uploaded file …]` label after the
    // text, which the bubble renders as a chip; mirror that so a files-only
    // send shows its files right away instead of an empty bubble.
    const fileLabels = (opts?.attachmentNames ?? [])
      .map(buildUploadedFileLabel)
      .join("")
    if (!trimmed && !fileLabels) return false

    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) {
      toast.error("Select a team and workspace before chatting.")
      return false
    }
    if (isSending.value) return false
    // Silent guard — the composer is `:disabled` for non-editors, so
    // reaching this branch means a programmatic call slipped through.
    // No toast: a user who legitimately shouldn't be sending shouldn't
    // see a "this is read-only" error narrated at them.
    if (!canEditActive.value) return false

    // Tag the optimistic user bubble with the current user's uid so the
    // avatar renders correctly from frame one. The server will write the
    // same value on its end (`save()` stamps `authorUid` from the
    // verified `auth.uid`), so the snapshot reconcile is a no-op for
    // this field.
    messages.value.push(
      createMessage({
        role: "user",
        content: `${trimmed}${fileLabels}`,
        authorUid: currentUser.value?.uid,
        ...(opts?.uiAction ? { uiAction: opts.uiAction } : {}),
        sentAt: new Date().toISOString(),
      })
    )
    // Empty agent placeholder; chunks mutate `.content` and `.segments`
    // in place as they stream in, so the bubble grows without the array
    // shape changing. Object identity is load-bearing: the renderer's
    // parse cache keys on the message object, so chunks must mutate this
    // same instance (not replace it) to keep the streaming-tail re-parse
    // path exclusive. We seed `segments: []` so tool calls (which arrive
    // as separate stream events from text) can splice in without
    // restructuring the message.
    const agentIndex = messages.value.length
    messages.value.push(
      createMessage({
        role: "agent",
        content: "",
        segments: [],
        sentAt: new Date().toISOString(),
      })
    )
    isSending.value = true
    liveFrom = agentIndex - 1

    const controller = new AbortController()
    inflightController = controller

    // Snapshot context refs at send time so a user toggling chips
    // mid-stream doesn't change what the model sees this turn.
    const contextNodes: BotChatNodeRef[] = attachedNodes.value.map((node) => ({
      scope: node.scope,
      nodeId: node.nodeId,
    }))
    // Snapshot the per-turn attachment selection at send time too, for the
    // same reason — mid-stream toggles shouldn't change this turn's media.
    const attachmentIds = [...selectedAttachmentIds.value]
    // Only forward `pinnedNode` when we're creating a new session AND
    // the caller (typically NodeInspectorSidebar's Bot tab) set a
    // pending pin. The server ignores it on resumed sessions, but we
    // clear it locally either way to keep the invariant clean.
    const pinnedNode =
      !sessionId.value && pendingPinnedNode.value
        ? { ...pendingPinnedNode.value }
        : undefined
    const isNewSession = !sessionId.value
    // A new chat's record is created with the settings sent below; an existing
    // one retries any that failed to save.
    if (isNewSession) unsavedSettings = {}
    else saveSettings()

    try {
      const result = await sendBotMessage.stream(
        {
          teamId,
          workspaceId,
          // For a brand-new chat with buffered uploads the composer mints the
          // id (so it can upload blobs to the right path before sending) and
          // passes it here; otherwise this is null (server mints) or the
          // resumed session id.
          sessionId: sessionId.value ?? opts?.newSessionId ?? null,
          ...connectionConsentParam(),
          message: trimmed,
          mode: mode.value,
          toolPermissionMode: toolPermissionMode.value,
          model: model.value,
          effort: effort.value,
          contextNodes,
          attachmentIds,
          ...(opts?.pendingAttachments && opts.pendingAttachments.length > 0
            ? { pendingAttachments: opts.pendingAttachments }
            : {}),
          ...(opts?.pendingDriveImports && opts.pendingDriveImports.length > 0
            ? { pendingDriveImports: opts.pendingDriveImports }
            : {}),
          ...(pinnedNode ? { pinnedNode } : {}),
          ...(opts?.fromSnapshotId
            ? { fromSnapshotId: opts.fromSnapshotId }
            : {}),
          ...(opts?.uiAction ? { uiAction: opts.uiAction } : {}),
          activeAgentId: activeAgentId.value,
        },
        { signal: controller.signal }
      )

      // The SDK mirrors a turn failure onto BOTH `result.stream` and
      // `result.data`. The for-await below throws first, jumping to the
      // catch — so `await result.data` is never reached and its rejection
      // would surface as a console "Unhandled Promise Rejection" alongside
      // the one we actually handle. Pre-observe it with a no-op; awaiting
      // the same promise on the success path below still works normally.
      void result.data.catch(() => {})

      // The first chunk pins the session id (flips the URL early, before
      // the reply finishes); a `transferToAgent` call may pivot the active
      // agent. Both land via `applyStreamEffects`.
      for await (const chunk of result.stream) {
        applyStreamEffects(applyStreamChunk(messages.value, agentIndex, chunk))
      }

      const final = await result.data
      adoptSession(final.sessionId)
      // Server's final reply is canonical for text; we don't overwrite
      // segments (the stream + sweep already filled them) because doing
      // so would clobber the in-place mutations the UI is rendering.
      // The next Firestore snapshot will reconcile any drift wholesale.
      const agent = messages.value[agentIndex]
      if (agent?.role === "agent") agent.content = final.reply
      // Pin persisted server-side as part of session creation; clear the
      // local pending state so a subsequent send doesn't try to re-pin.
      if (pinnedNode) pendingPinnedNode.value = null
      // Fire-and-forget: pinning is a nicety, not something a failed
      // call should surface as a send error.
      if (isNewSession && options?.autoPin)
        void pinSession(final.sessionId, true)
      return true
    } catch (error) {
      // A user-driven cancel (session switch / unmount) lands here as an
      // AbortError — silent rollback, no toast.
      const isAbort = controller.signal.aborted
      if (!isAbort) {
        console.error("[useBotChat] sendBotMessage failed:", error)
        // failed-precondition carries a server-authored, actionable reason
        // (e.g. a connection needing reauth); retrying won't help, so show it.
        toast.error(
          hasFirebaseErrorCode(error, "failed-precondition")
            ? getErrorMessage(error)
            : "Failed to send message. Please try again."
        )
      }
      // Roll back the agent placeholder + the user message we optimistically
      // pushed. Using splice (not two pops) so we only mutate the slice we
      // own, even if a snapshot reconciliation snuck a write in between.
      messages.value.splice(agentIndex - 1, 2)
      return false
    } finally {
      // Only clear the controller if it's still ours — a later send may
      // have already swapped a new one in (e.g., abort + immediate retry).
      if (inflightController === controller) inflightController = null
      endLive()
      isSending.value = false
    }
  }

  // Edit-and-resend. Show the chat up to the edited bubble, then send the new
  // text as a turn from the bubble's parent snapshot. A failed turn that
  // committed nothing leaves the head where it was, so restore the old view;
  // one that committed an error turn moved the head, and the transcript sync
  // below loads it.
  const sendUIAction = (action: GenUIAction): Promise<boolean> =>
    sendMessage(genUIActionText(action), { uiAction: action })

  const editAndResend = async (messageId: string, text: string) => {
    if (isSending.value || !sessionId.value || !canEditActive.value) return
    const at = messages.value.findIndex((m) => m.id === messageId)
    const fromSnapshotId = messages.value[at]?.parentSnapshotId
    if (at < 0 || !fromSnapshotId) return
    const previous = messages.value
    messages.value = previous.slice(0, at)
    // Let the truncation hit the DOM on its own first: the chat scroller
    // spots a new turn as an item past the previous count, so a same-tick
    // shrink + append would hide the resent turn inside the old range.
    await nextTick()
    const ok = await sendMessage(text, { fromSnapshotId })
    if (!ok) messages.value = previous
  }
  // Continue a failed turn. The continuation streams into a new agent bubble
  // under the error reply; on success the head moves and the transcript sync
  // below swaps both for the server's merged bubble (tool cards + the rest of
  // the reply). On failure the server keeps the error turn as the head, so
  // dropping the placeholder restores the view.
  const continueFailedTurn = async () => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const sid = sessionId.value
    if (!teamId || !workspaceId || !sid) return
    if (isSending.value || !canEditActive.value) return

    const agentIndex = messages.value.length
    messages.value.push(
      createMessage({
        role: "agent",
        content: "",
        segments: [],
        sentAt: new Date().toISOString(),
      })
    )
    isSending.value = true
    liveFrom = agentIndex
    const controller = new AbortController()
    inflightController = controller
    try {
      const result = await sendBotMessage.stream(
        {
          teamId,
          workspaceId,
          sessionId: sid,
          message: "",
          continueFailedTurn: true,
          ...connectionConsentParam(),
          mode: mode.value,
          toolPermissionMode: toolPermissionMode.value,
          model: model.value,
          effort: effort.value,
          contextNodes: attachedNodes.value.map((node) => ({
            scope: node.scope,
            nodeId: node.nodeId,
          })),
          activeAgentId: activeAgentId.value,
        },
        { signal: controller.signal }
      )
      // Same dual-channel failure mirroring as `sendMessage`.
      void result.data.catch(() => {})
      for await (const chunk of result.stream) {
        applyStreamEffects(applyStreamChunk(messages.value, agentIndex, chunk))
      }
      await result.data
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error("[useBotChat] continueFailedTurn failed:", error)
        toast.error("Couldn't continue the reply. Please try again.")
      }
      messages.value.splice(agentIndex, 1)
    } finally {
      if (inflightController === controller) inflightController = null
      endLive()
      isSending.value = false
    }
  }

  // ── Versions and branches ─────────────────────────────────────────────────
  //
  // Each turn is a snapshot; edits and regenerations are siblings under the
  // prompt's parent snapshot, filed in the record's `snapshotChildren`. The
  // shown version is the sibling on the path from the loaded head to the root.

  const snapshotChildren = computed(
    () => activeSessionQuery.data.value?.snapshotChildren ?? {}
  )
  const headPath = computed(() => {
    const parentOf = new Map<string, string>()
    for (const [parent, ids] of Object.entries(snapshotChildren.value)) {
      for (const id of ids) parentOf.set(id, parent)
    }
    const path = new Set<string>()
    let id = loadedHeadSnapshotId.value
    while (id && !path.has(id)) {
      path.add(id)
      id = parentOf.get(id) ?? null
    }
    return path
  })

  const replyVersions: BotChatContext["replyVersions"] = (messageId) => {
    const at = messages.value.findIndex((m) => m.id === messageId)
    if (messages.value[at]?.role !== "agent") return null
    const prompt = messages.value
      .slice(0, at)
      .findLast((m) => m.role === "user")
    const ids = prompt?.parentSnapshotId
      ? (snapshotChildren.value[prompt.parentSnapshotId] ?? [])
      : []
    const index = ids.findIndex((id) => headPath.value.has(id))
    return ids.length > 1 && index >= 0 ? { index, ids } : null
  }

  const switchVersion: BotChatContext["switchVersion"] = async (snapshotId) => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const id = sessionId.value
    if (!teamId || !workspaceId || !id || isSending.value) return false
    try {
      await switchBotSessionBranch({
        teamId,
        workspaceId,
        sessionId: id,
        snapshotId,
      })
      await reloadTranscript()
      return true
    } catch (error) {
      console.error("[useBotChat] switchVersion failed:", error)
      return false
    }
  }

  // The chat as of an agent reply: the snapshot the next prompt started from,
  // or — for the last reply — the loaded head, once it's the record's head
  // (right after a send the transcript still shows the stream). For a user
  // message: its parent snapshot, the chat just before it (the root for the
  // first message, so that branch starts empty).
  const branchPoint: BotChatContext["branchPoint"] = (messageId) => {
    const at = messages.value.findIndex((m) => m.id === messageId)
    const message = messages.value[at]
    if (message?.role === "user") return message.parentSnapshotId ?? null
    if (message?.role !== "agent") return null
    const next = messages.value.slice(at + 1).find((m) => m.role === "user")
    if (next) return next.parentSnapshotId ?? null
    const head = loadedHeadSnapshotId.value
    return head && head === activeSessionQuery.data.value?.headSnapshotId
      ? head
      : null
  }

  const branchChat: BotChatContext["branchChat"] = async (
    snapshotId,
    draft
  ) => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const id = sessionId.value
    if (!teamId || !workspaceId || !id) return false
    try {
      const { data } = await branchBotSession({
        teamId,
        workspaceId,
        sessionId: id,
        snapshotId,
      })
      await selectSession(data.sessionId)
      // After the switch: a draft set before it would be scoped to the chat
      // being left.
      if (draft) composerDraft.value = draft
      return true
    } catch (error) {
      console.error("[useBotChat] branchChat failed:", error)
      return false
    }
  }

  // Resume a paused chat by submitting the user's answer to an interrupt.
  // Unlike `sendMessage`, we DON'T push a new bubble — the chat continues
  // streaming into the same agent message that contains the interrupt
  // segment. The optimistic UI step here is filling in the interrupt's
  // `output` immediately so the form vanishes the moment the user clicks
  // "Submit", before the model's continuation arrives.
  const respondToInterrupt: BotChatContext["respondToInterrupt"] = async ({
    messageId,
    ref,
    name,
    answer,
  }) => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const sid = sessionId.value
    if (!teamId || !workspaceId || !sid) {
      toast.error("This chat hasn't been saved yet — try again in a moment.")
      return
    }
    if (isSending.value) return
    if (!canEditActive.value) return

    // Locate the agent message + interrupt segment we're answering. We
    // do this by id (stable for the lifetime of the array) so the call
    // site doesn't have to know array indices.
    const agentIndex = messages.value.findIndex((m) => m.id === messageId)
    if (agentIndex < 0) return
    const agent = messages.value[agentIndex]
    if (agent?.role !== "agent") return
    const segments = agent.segments
    if (!segments) return
    const target = segments.find(
      (s): s is Extract<BotChatSegment, { kind: "tool" }> =>
        s.kind === "tool" &&
        s.tool.name === name &&
        s.tool.isInterrupt === true &&
        (ref ? s.tool.ref === ref : true)
    )
    if (!target) return

    // Optimistic: mark the interrupt resolved with the user's answer so
    // the form disappears instantly. If the server rejects (validation,
    // permission, network), we restore the form in `catch` below.
    const previousOutput = target.tool.output
    target.tool.output = answer
    target.tool.isInterrupt = false

    isSending.value = true
    liveFrom = agentIndex

    const controller = new AbortController()
    inflightController = controller

    const contextNodes: BotChatNodeRef[] = attachedNodes.value.map((node) => ({
      scope: node.scope,
      nodeId: node.nodeId,
    }))

    try {
      const result = await respondToBotInterrupt.stream(
        {
          teamId,
          workspaceId,
          sessionId: sid,
          ref,
          name,
          response: answer,
          // Answering a connection write card is itself the go-ahead to act
          // through the answering member's account.
          ...(CONNECTION_WRITE_TOOL_NAMES.includes(name)
            ? { useMyConnections: true }
            : connectionConsentParam()),
          mode: mode.value,
          toolPermissionMode: toolPermissionMode.value,
          model: model.value,
          effort: effort.value,
          contextNodes,
          // Forward the current agent selection so a user who flipped
          // agents mid-interrupt has the resume turn dispatched under
          // the new persona instead of the one that asked the question.
          activeAgentId: activeAgentId.value,
        },
        { signal: controller.signal }
      )

      // Same dual-channel failure mirroring as `sendMessage` above — see
      // the comment there. Observe `data` so a mid-stream failure
      // surfaces once (via the loop's throw), not twice.
      void result.data.catch(() => {})

      for await (const chunk of result.stream) {
        applyStreamEffects(applyStreamChunk(messages.value, agentIndex, chunk))
      }

      const final = await result.data
      sessionId.value = final.sessionId
      // Don't overwrite `agent.content` here — it now holds (the existing
      // pre-interrupt text) + (the model's continuation). The server's
      // `final.reply` is just the continuation, so blindly assigning it
      // would lose the prefix. The next Firestore snapshot is the
      // canonical reconcile.
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error("[useBotChat] respondToBotInterrupt failed:", error)
        toast.error("Couldn't submit your answer. Please try again.")
      }
      // Roll back the optimistic resolution so the user can re-submit — a
      // stopped resume committed no answer either.
      target.tool.output = previousOutput
      target.tool.isInterrupt = true
    } finally {
      if (inflightController === controller) inflightController = null
      endLive()
      isSending.value = false
    }
  }

  const selectSession = async (id: string) => {
    if (!id) return
    if (sessionId.value === id && messages.value.length > 0) return

    // Cold boots call this before the auth store has resolved team and
    // workspace — pop-out windows resuming a handed-over session and
    // `/bot/:id` deep links both fire it straight from setup. Wait for
    // the ids to land instead of failing, so callers don't each need a
    // readiness gate. On timeout (signed in with no team selected —
    // session lists can't render rows without one, so this is not a
    // reachable click path) fall through to the existing toast.
    if (!currentTeamId.value || !currentWorkspaceId.value) {
      await until(() =>
        Boolean(currentTeamId.value && currentWorkspaceId.value)
      ).toBe(true, { timeout: 15_000 })
    }

    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) {
      toast.error("Select a team and workspace before opening a chat.")
      return
    }
    if (isLoadingSession.value) return

    // Switching to a different session — kill any in-flight stream from
    // the previous one so its chunks don't bleed into this load.
    abortInflightSend()

    const cached = cachedTranscript(id)
    isLoadingSession.value = !cached || !listedSession(id)
    try {
      const [data, session] = await Promise.all([
        cached ?? fetchTranscript({ teamId, workspaceId, sessionId: id }),
        loadRecord(teamId, workspaceId, id),
      ])
      leaveSettings()
      sessionId.value = data.sessionId
      messages.value = data.messages.map(createMessage)
      loadedHeadSnapshotId.value = data.headSnapshotId
      setAttachedNodes([])
      if (session) {
        restoreAttachedNodes(session)
        restoreSettings(session)
      } else {
        resetSettings()
      }
      pendingPinnedNode.value = null
      // A reply staged against the previous chat doesn't belong here.
      replyContext.value = null
      editContext.value = null
    } catch (error) {
      console.error("[useBotChat] loadBotSession failed:", error)
      // If the session is gone (deleted from another tab, the user
      // just deleted it, or a stale link), don't leave the UI stuck
      // on a chat we can't open. Drop to a fresh-session state so the
      // page-level `state → URL` watcher pushes off /bot/{id}.
      const code = (error as { code?: string })?.code
      if (
        code === "functions/not-found" ||
        code === "not-found" ||
        code === "functions/permission-denied" ||
        code === "permission-denied"
      ) {
        startNewSession()
        toast.error("This chat is no longer available.")
        options?.onSessionUnavailable?.(id, false)
      } else {
        toast.error("Failed to open chat. Please try again.")
      }
    } finally {
      isLoadingSession.value = false
    }
  }

  const renameSession = (id: string, title: string): Promise<boolean> =>
    sessionActions.renameSession(id, title)

  const archiveSession = (id: string, archived: boolean): Promise<boolean> =>
    sessionActions.archiveSession(id, archived)

  const pinSession = async (id: string, pinned: boolean): Promise<void> => {
    await sessionActions.pinSession(id, pinned)
  }

  const removeSession = async (id: string): Promise<boolean> => {
    if (
      !currentTeamId.value ||
      !currentWorkspaceId.value ||
      isMutatingSession.value
    ) {
      return false
    }

    // Optimistic local reset BEFORE the await: when we're deleting the
    // active session, we drop sessionId/messages immediately so the
    // page's `state → URL` watcher pushes off /bot/{id} right away.
    // Doing this after the await leaves a race window — the Firestore
    // listener can prune the doc from `mySessions`, which flips
    // `activeSession` to null and (via its own watcher) calls
    // startNewSession asynchronously. During that window the URL still
    // points at the doomed id, and the doc's onSnapshot can surface a
    // permission-denied error (rules need `resource.data` which no
    // longer exists), leaving the UI showing a stale "Failed to open
    // chat" toast for the session we just deleted.
    const wasActive = sessionId.value === id
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (wasActive) startNewSession()
    const removed = await sessionActions.removeSession(id)
    if (wasActive && removed) options?.onSessionUnavailable?.(id, true)
    else if (
      wasActive &&
      currentTeamId.value === teamId &&
      currentWorkspaceId.value === workspaceId &&
      !sessionId.value
    ) {
      await selectSession(id)
    }
    return removed
  }

  const setActiveVisibility = async (visibility: IBotSessionVisibility) => {
    const id = sessionId.value
    if (!id) {
      toast.error("Send at least one message before changing visibility.")
      return
    }

    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) return

    if (visibility === "public") {
      toast.info("Public chats are coming soon.")
      return
    }
    // Silent guard — the radio is `:disabled` and `onVisibilityChange`
    // also early-returns for non-admins, so reaching this branch means
    // a programmatic call slipped through. No toast: members shouldn't
    // see permission errors narrated at them for actions the UI was
    // supposed to prevent.
    if (!canChangeVisibilityActive.value) return
    if (isUpdatingVisibility.value) return

    isUpdatingVisibility.value = true
    try {
      await updateBotSessionVisibility({
        teamId,
        workspaceId,
        sessionId: id,
        visibility,
      })
      // The Firestore snapshot listener will reflect the change reactively
      // through `mySessions` / `sharedSessions` — no local mutation needed.
      // Owners stay on their chat; non-owners who lose read access are
      // handled by the active-doc watcher below (it sees `data.value`
      // flip non-null → null when security rules revoke their read).
    } catch (error) {
      console.error("[useBotChat] updateBotSessionVisibility failed:", error)
      toast.error("Failed to update chat visibility.")
    } finally {
      isUpdatingVisibility.value = false
    }
  }

  return {
    messages,
    sessionId,
    isSending,
    isLoadingSession,
    isUpdatingVisibility,
    isMutatingSession,
    canSend,
    mode,
    activeModeOption,
    model,
    availableModelsByProvider,
    effort,
    toolPermissionMode,
    updateSettings,
    activeAgentId,
    activeAgent,
    activeAgentStatus,
    selectAgent,
    mySessions,
    archivedMySessions,
    sharedSessions,
    isLoadingSessions,
    activeSession,
    activeVisibility,
    isActiveOwner,
    useMyConnections,
    setUseMyConnections,
    isActiveArchived,
    canEditActive,
    canChangeVisibilityActive,
    canManageActive,
    sendMessage,
    sendUIAction,
    editAndResend,
    continueFailedTurn,
    replyVersions,
    switchVersion,
    branchPoint,
    branchChat,
    stopSending,
    respondToInterrupt,
    selectSession,
    startNewSession,
    setActiveVisibility,
    renameSession,
    archiveSession,
    pinSession,
    removeSession,
    attachedNodes,
    canAttachMoreNodes,
    attachNode,
    detachNode,
    clearAttachedNodes,
    selectedAttachmentIds,
    toggleAttachmentSelection,
    clearAttachmentSelection,
    pendingUploadFiles,
    pendingDriveImports,
    selectOrCreateNodeSession,
    startNewPinnedNodeSession,
    pendingPinnedNode,
    replyContext,
    editContext,
    composerDraft,
    adoptedSessionId,
  }
}
