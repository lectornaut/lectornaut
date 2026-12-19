<script lang="ts" setup>
import {
  BotChatContextKey,
  BOT_CHAT_EFFORT_OPTIONS,
  BOT_CHAT_MAX_ATTACHED_NODES,
  BOT_CHAT_MODE_OPTIONS,
  type BotChatMode,
  type BotChatNodeRef,
} from "@/composables/useBotChat"
import ComposerMarkdownInput from "@/components/app/bot/ComposerMarkdownInput.vue"
import { useConnectionStatus } from "@/composables/useConnectionStatus"
import { useDictation } from "@/composables/useDictation"
import type { BotSessionPendingAttachment } from "@/composables/useFunctions"
import {
  stageBotSessionAttachmentBlob,
  useSessionAttachmentsState,
  type BotSessionAttachmentContext,
} from "@/composables/useSessionAttachments"
import { getAgentSource, isBuiltInAgentId } from "@/data/builtInAgents"
import { BOT_NODE_TOOL_CATALOG, BOT_TOOL_CATALOG } from "@/data/botTools"
import {
  IconAi,
  IconArrowUp,
  IconAsterisk,
  IconAtSign,
  IconBadgeCheck,
  IconBot,
  IconFile,
  IconFolder,
  IconLogosGoogleDrive,
  IconMic,
  IconPencil,
  IconPlus,
  IconReply,
  IconSquare,
  IconUpload,
  IconX,
} from "@/data/icons"
import { findBotModel } from "@/helpers/defaults"
import {
  formatAttachmentSize,
  NODE_ATTACHMENT_MAX_FILE_SIZE_BYTES,
} from "@/helpers/node-attachments"
import { generateId } from "@/helpers/utilities"
import { useIntegrationsStore } from "@/stores/integrationsStore"
import { useAuthStore } from "@/stores/authStore"
import { useFileTreeStore } from "@/stores/fileTreeStore"
import { useMembershipStore } from "@/stores/membershipStore"
import { useTeamAgentsStore } from "@/stores/teamAgentsStore"
import { useTeamCustomToolsStore } from "@/stores/teamCustomToolsStore"
import type {
  IBotAgentModel,
  IBotChatEffort,
  ITeamAgent,
  ITeamCustomTool,
} from "@/types/domain"
import { isAgentMembership } from "@/types/membership"
import type { WorkspaceNodeScope } from "@/types/nodes"
import { can, Capabilities } from "@/types/permissions"
import { storeToRefs } from "pinia"
import {
  BOT_TOOL_PERMISSION_MODES,
  PLAN_FLOOR_MODEL,
} from "@lectornaut/shared/domain"
import { CONNECTION_TOOL_KEYS } from "@lectornaut/shared/domain"
import { computed, inject, nextTick, ref, watch, watchEffect } from "vue"
import type { Component } from "vue"
import { toast } from "@/helpers/toast"

const { t } = useI18n()

// No `withDefaults` here: the placeholder default depends on `t()` from
// `useI18n()`, which is `const`-bound inside setup and thus unavailable
// at the module-scope evaluation point where the compiler hoists prop
// defaults. The fallback is applied at the consumption site below
// (`inputPlaceholder`) instead, which has full access to local refs.
const props = defineProps<{
  placeholder?: string
}>()

const userInput = ref("")
const inputRef = ref<InstanceType<typeof ComposerMarkdownInput> | null>(null)

const botChat = inject(BotChatContextKey)
const isSending = computed(() => botChat?.isSending.value ?? false)
const canSend = computed(() => botChat?.canSend.value ?? false)
const canEditActive = computed(() => botChat?.canEditActive.value ?? true)
const isActiveArchived = computed(
  () => botChat?.isActiveArchived.value ?? false
)
const isReadOnly = computed(
  () => !!botChat?.sessionId.value && !canEditActive.value
)

// Replying in someone else's shared chat: connection tools would act through
// MY accounts and put what they read into a transcript I do not own. They
// stay off for my replies here until I turn them on (confirmed below).
const { installed: connectionInstalled } = useConnectionStatus()
const showConnectionConsent = computed(
  () =>
    !!botChat?.sessionId.value &&
    !botChat.isActiveOwner.value &&
    canEditActive.value &&
    CONNECTION_TOOL_KEYS.some((key) => connectionInstalled("tool", key))
)
const usesMyConnections = computed(
  () => botChat?.useMyConnections.value ?? false
)
const confirmConnectionsOpen = ref(false)

// ── Voice dictation (Web Speech API) ──────────────────────────────────────
// Appends spoken words to the composer input; see `useDictation`. The mic
// button (left of Send) toggles it and is hidden when dictation is
// unavailable — unsupported by the browser, or switched off in Preferences.
// `handleSend` stops it so a trailing result can't repopulate the
// just-cleared field.
const {
  isAvailable: isDictationAvailable,
  isListening: isDictating,
  toggleDictation,
  stopDictation,
} = useDictation(userInput)

// ── Attached node context ────────────────────────────────────────────────────
//
// Workspace nodes (files/folders) the user picked as ground-truth context
// for this chat session. Sent on every send. Lives on the injected
// BotChatContext, so the side-panel, AiAsk window, and Bot inspector tab
// all see the same set when bound to the same composable instance.

const authStore = useAuthStore()
const fileTreeStore = useFileTreeStore()
const { currentTeamId, currentWorkspaceId } = storeToRefs(authStore)

const attachedNodes = computed<BotChatNodeRef[]>(
  () => botChat?.attachedNodes.value ?? []
)
const hasAttachedNodes = computed(() => attachedNodes.value.length > 0)

// Side-effect: when a node ref is attached we may not yet have its doc
// cached in the file-tree store (the user could have picked it from a
// route they never expanded). Calling `ensureNodeLoaded` per ref hydrates
// the store so the chip's name + icon render correctly.
watch(
  () => attachedNodes.value.map((n) => `${n.scope}:${n.nodeId}`).join(","),
  () => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (!teamId || !workspaceId) return
    for (const node of attachedNodes.value) {
      const existing = fileTreeStore.getNode(
        node.scope,
        teamId,
        workspaceId,
        node.nodeId
      )
      if (!existing) {
        void fileTreeStore.ensureNodeLoaded(
          node.scope,
          teamId,
          workspaceId,
          node.nodeId
        )
      }
    }
  },
  { immediate: true }
)

// Retain the workspace for every scope that currently has an attached
// node so the file-tree store doesn't evict it when no `FileTree` is
// mounted. Without this, the picker sheet (which is the only retainer
// on the `/bot` route) tears down on close — `releaseWorkspace` hits
// count=0, `cleanupWorkspaceState` wipes `nodesByWorkspace[key]`, and
// the next `attachedNodeDetails` read flips every chip into the
// "missing or archived" state. By retaining alongside the attachments
// themselves, this component holds onto the workspace state for as
// long as it is meaningful.
//
// `watchEffect` is the right primitive here: its cleanup callback fires
// before the next run AND on unmount, so a scope going away (detach,
// workspace switch, send-cleared) always pairs with a matching
// `releaseWorkspace` — no manual diffing of old-vs-new scopes.
watchEffect((onCleanup) => {
  const teamId = currentTeamId.value
  const workspaceId = currentWorkspaceId.value
  if (!teamId || !workspaceId) return

  const scopes = new Set<WorkspaceNodeScope>(
    attachedNodes.value.map((node) => node.scope)
  )
  for (const scope of scopes) {
    fileTreeStore.retainWorkspace(scope, teamId, workspaceId)
  }

  onCleanup(() => {
    for (const scope of scopes) {
      fileTreeStore.releaseWorkspace(scope, teamId, workspaceId)
    }
  })
})

interface AttachedNodeDisplay {
  scope: WorkspaceNodeScope
  nodeId: string
  name: string
  type: "folder" | "file"
  /**
   * Resolved availability:
   *   - `ok`        — node exists and is active
   *   - `archived`  — node exists but is soft-deleted (recoverable)
   *   - `deleted`   — node doc doesn't resolve (gone from Firestore, or
   *     team/workspace not loaded yet — the hydration watcher above
   *     calls `ensureNodeLoaded`, so a persisted `deleted` is "really
   *     gone")
   */
  status: "ok" | "archived" | "deleted"
}

const attachedNodeDetails = computed<AttachedNodeDisplay[]>(() => {
  const teamId = currentTeamId.value
  const workspaceId = currentWorkspaceId.value
  return attachedNodes.value.map((ref) => {
    if (!teamId || !workspaceId) {
      return {
        scope: ref.scope,
        nodeId: ref.nodeId,
        name: ref.nodeId,
        type: "file" as const,
        status: "deleted" as const,
      }
    }
    const node = fileTreeStore.getNode(
      ref.scope,
      teamId,
      workspaceId,
      ref.nodeId
    )
    if (!node) {
      return {
        scope: ref.scope,
        nodeId: ref.nodeId,
        name: ref.nodeId,
        type: "file" as const,
        status: "deleted" as const,
      }
    }
    return {
      scope: ref.scope,
      nodeId: ref.nodeId,
      name: node.name,
      type: node.type,
      status: node.isArchived ? ("archived" as const) : ("ok" as const),
    }
  })
})

const hasUnavailableAttachment = computed(() =>
  attachedNodeDetails.value.some((node) => node.status !== "ok")
)

const detachAttachedNode = (node: BotChatNodeRef) => {
  botChat?.detachNode(node)
}

const attachSheetOpen = ref(false)
const activeAttachScope = ref<WorkspaceNodeScope>("code")

const updateActiveAttachScope = (value: string | number) => {
  if (value === "code" || value === "write") {
    activeAttachScope.value = value
  }
}

const canOpenAttachSheet = computed(
  () =>
    !isReadOnly.value &&
    !isActiveArchived.value &&
    !!currentTeamId.value &&
    !!currentWorkspaceId.value
)

// ── Session attachments (uploaded files) ──────────────────────────────────
//
// Uploaded files live on the chat session (full CRUD in the Bot inspector's
// "Attachments" tab). Here we expose a quick "Upload files" action + chips
// for the per-turn selection so the recurring token cost stays visible.
// Scoped to the current session id; on a brand-new chat (null) this query is
// idle and picks are buffered locally instead (see `pendingUploadFiles`),
// then staged + sent with the first message — so uploads no longer wait on a
// session existing.
const sessionAttachmentContext = computed<BotSessionAttachmentContext | null>(
  () => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    const sessionId = botChat?.sessionId.value ?? null
    if (!teamId || !workspaceId || !sessionId) return null
    return { teamId, workspaceId, sessionId }
  }
)
const { attachments: sessionAttachments, createAttachmentFromFile } =
  useSessionAttachmentsState(sessionAttachmentContext)

const selectedAttachmentIds = computed<string[]>(
  () => botChat?.selectedAttachmentIds.value ?? []
)
const selectedAttachments = computed(() =>
  selectedAttachmentIds.value.map((id) => ({
    id,
    name:
      sessionAttachments.value.find((entry) => entry.id === id)?.displayName ??
      "File",
  }))
)
const hasSelectedAttachments = computed(
  () => selectedAttachments.value.length > 0
)
const deselectAttachment = (id: string) =>
  botChat?.toggleAttachmentSelection(id)

// Uploads no longer require an existing session: on a brand-new chat the
// picked files are buffered locally (preview chips) and their bytes are staged
// + sent with the first message (see `handleSend`). The gate matches "attach
// context" — team + workspace + editable.
const canUploadFiles = computed(() => canOpenAttachSheet.value)

// Brand-new chat (no session id yet): files the user picked, held as local
// previews and uploaded only when the first message is sent. Deferring the
// upload to send avoids creating a session — or orphaning blobs — for a chat
// the user never sends. On an existing session the immediate-upload path in
// `watch(uploadFiles)` is used instead.
// Shared on the BotChatContext so the inspector's Attachments tab can buffer
// into the same first-message staging path (see `useBotChat`). Fallback ref
// keeps the component self-contained if rendered without a provider.
const pendingUploadFiles = botChat?.pendingUploadFiles ?? ref<File[]>([])
const hasPendingUploads = computed(() => pendingUploadFiles.value.length > 0)
const removePendingUpload = (index: number) => {
  pendingUploadFiles.value.splice(index, 1)
}

// Drive picks buffered for the first message (see `useBotChat`). Picked in the
// inspector's Attachments tab, shown here too so the composer reflects exactly
// what the next send carries.
const pendingDriveImports =
  botChat?.pendingDriveImports ??
  ref<{ fileId: string; displayName: string }[]>([])
const hasPendingDriveImports = computed(
  () => pendingDriveImports.value.length > 0
)
const removePendingDriveImport = (index: number) => {
  pendingDriveImports.value.splice(index, 1)
}

const { files: uploadFiles, open: openUploadDialog } = useFileDialog({
  multiple: true,
})
const triggerSessionUpload = () => {
  if (!canUploadFiles.value) return
  openUploadDialog()
}
watch(uploadFiles, async (files) => {
  if (!files || files.length === 0) return
  // Brand-new chat: no session id to upload into yet. Buffer the files as
  // local previews; their bytes are staged + attached with the first message
  // in `handleSend`. Size-check up front so an oversized pick is rejected
  // before send (the stage step + server re-check it too).
  if (!botChat?.sessionId.value) {
    for (const file of Array.from(files)) {
      if (file.size > NODE_ATTACHMENT_MAX_FILE_SIZE_BYTES) {
        toast.error(`${file.name} is larger than 25 MB.`)
        continue
      }
      pendingUploadFiles.value.push(file)
    }
    return
  }
  // Existing session: upload immediately and select for the next turn.
  let success = 0
  for (const file of Array.from(files)) {
    try {
      const id = await createAttachmentFromFile(file)
      if (!selectedAttachmentIds.value.includes(id)) {
        botChat?.toggleAttachmentSelection(id)
      }
      success += 1
    } catch (uploadError) {
      toast.error((uploadError as Error).message)
    }
  }
  if (success > 0) {
    toast.success(
      success === 1 ? "File attached." : `${success} files attached.`
    )
  }
})

/**
 * Per-scope id sets the FileTree uses to render checkmarks. Derived
 * straight from `attachedNodes` so toggling on the server-side cap or
 * the dedupe-in-attachNode immediately reflects in the picker UI.
 */
const codeAttachedIds = computed<string[]>(() =>
  attachedNodes.value
    .filter((node) => node.scope === "code")
    .map((node) => node.nodeId)
)
const writeAttachedIds = computed<string[]>(() =>
  attachedNodes.value
    .filter((node) => node.scope === "write")
    .map((node) => node.nodeId)
)

/**
 * Row click in multiple-select mode is a toggle: pick an unattached
 * node to attach (subject to the 10-item cap enforced inside
 * `attachNode`), or pick an already-attached node to detach. The sheet
 * stays open so a user can adjust several attachments in a row without
 * re-opening the picker.
 */
const handleAttachNodeSelect = (
  scope: WorkspaceNodeScope,
  node: { id: string }
) => {
  if (!botChat) return
  const ref = { scope, nodeId: node.id }
  const isAttached = attachedNodes.value.some(
    (existing) => existing.scope === scope && existing.nodeId === node.id
  )
  if (isAttached) {
    botChat.detachNode(ref)
    return
  }
  botChat.attachNode(ref)
}

// Mode selector — the dropdown in the composer toolbar. We bind to
// `botChat.mode` directly so the side panel and composer stay in sync,
// and so the next `sendMessage` automatically picks up the new mode.
// Options live in `useBotChat` so labels and descriptions are shared
// with the side-panel explainer (single source of truth).
const modeOptions = BOT_CHAT_MODE_OPTIONS
const mode = computed<BotChatMode>(() => botChat?.mode.value ?? "auto")
const onModeChange = (next: unknown) => {
  if (!botChat) return
  if (typeof next !== "string") return
  if (!modeOptions.some((o) => o.value === next)) return
  botChat.mode.value = next as BotChatMode
}

const modeLabel = (value: BotChatMode): string => {
  // Map mode → i18n key. Keeping this explicit (rather than `t(\`ai.${value}\`)`)
  // so the i18n-extractor toolchain can statically discover the keys.
  if (value === "auto") return t("ai.auto")
  if (value === "agent") return t("ai.agent")
  return t("ai.manual")
}

const toolPermissionMode = computed(
  () => botChat?.toolPermissionMode.value ?? "ask"
)
const onToolPermissionModeChange = (next: unknown) => {
  const value = BOT_TOOL_PERMISSION_MODES.find((mode) => mode === next)
  if (botChat && value) botChat.toolPermissionMode.value = value
}

// ── Active model picker ──────────────────────────────────────────────────────
//
// Mirrors the mode dropdown's pattern: bind directly to `botChat.model`
// so the next `sendMessage` automatically picks up the chosen model and
// the side-panel (when it gains a model surface) stays in sync. The
// composable owns the seed-from-team-default, rehydrate-on-session-load,
// and clamp-to-allowlist behaviors so this component only renders.
//
// `availableModelsByProvider` is already filtered+grouped by the team's
// current provider/model toggles, so admins disabling a publisher
// removes its group here in the same tick — no extra plumbing.
//
// The `??` fallback never fires in practice (the `/bot` route and the
// inspector tab both `provide()` the context before mounting this
// component), but matches the mode dropdown's "default to auto"
// pattern so the trigger always has *something* to render.
const model = computed<IBotAgentModel>(
  () => botChat?.model.value ?? PLAN_FLOOR_MODEL
)
const availableModelsByProvider = computed(
  () => botChat?.availableModelsByProvider.value ?? []
)
// Catalog lookup for the *currently selected* model so the trigger
// renders a compact name + badge identical to the read-only display
// it replaces. `findBotModel` returns a synthetic stub for unknown ids
// so an out-of-catalog wire-name (server ahead of client) still
// renders something instead of crashing the trigger.
const activeModel = computed(() => findBotModel(model.value))
const onModelChange = (next: unknown) => {
  if (!botChat) return
  if (typeof next !== "string") return
  // Defensive — server clamps to the allowlist on receive, but rejecting
  // out-of-list picks here avoids a UI flicker where the trigger shows
  // a model that the next send would silently substitute.
  const allowed = availableModelsByProvider.value.some((group) =>
    group.models.some((entry) => entry.id === next)
  )
  if (!allowed) return
  botChat.model.value = next as IBotAgentModel
}

// ── Effort picker ────────────────────────────────────────────────────────────
//
// Mirrors the mode/model pattern: bind to `botChat.effort` so the next
// `sendMessage` picks it up. `null` = provider default. The submenu only
// renders for models whose full stack can deliver a level
// (`activeModel.supportsEffort`); the server independently drops picks the
// dispatched model can't take, so hiding here is purely cosmetic.
const effortOptions = BOT_CHAT_EFFORT_OPTIONS
const effort = computed<IBotChatEffort | null>(
  () => botChat?.effort.value ?? null
)

// Sentinel mirrors AGENT_DEFAULT_VALUE: radio items need a non-empty string
// value, and `null` (provider default) can't round-trip through reka-ui's
// string-keyed model.
const EFFORT_DEFAULT_VALUE = "__default__"

const effortSelectValue = computed(() => effort.value ?? EFFORT_DEFAULT_VALUE)

const onEffortChange = (next: unknown) => {
  if (!botChat) return
  if (typeof next !== "string") return
  if (next === EFFORT_DEFAULT_VALUE) {
    botChat.effort.value = null
    return
  }
  if (!effortOptions.some((o) => o.value === next)) return
  botChat.effort.value = next as IBotChatEffort
}

const effortLabel = (value: IBotChatEffort): string => {
  // Explicit map (rather than `t(\`ai.effort${value}\`)`) so the
  // i18n-extractor toolchain can statically discover the keys.
  if (value === "low") return t("ai.effortLow")
  if (value === "medium") return t("ai.effortMedium")
  return t("ai.effortHigh")
}

// ── Active agent picker (multi-agent persona swap) ────────────────────────
//
// Sidebar/inline badges let the user swap the conversation's persona
// without leaving the composer. We mirror the model+mode pattern: bind
// to `botChat.activeAgentId` directly so the next `sendMessage` picks
// up the change.
//
// Two related lists govern this UI:
//   - `pickerAgents` (the store's merged view) — what the user can
//     PICK FROM. Built-in presets (gated by `agentConfig.builtInAgents`)
//     come first, then enabled non-archived custom agents.
//   - `activeAgent` (the composable's full-list lookup) — the record
//     for the currently-bound agent, possibly disabled / archived /
//     deleted. Powers the badge label + status sub-label even when
//     the agent has fallen out of `pickerAgents`.
//
// The status sub-label ("Disabled" / "Archived" / "Deleted") comes
// from `botChat.activeAgentStatus` and renders inline on the active
// badge so the user sees at a glance why the chat may be dispatching
// under a different persona than the badge name suggests.

const teamAgentsStore = useTeamAgentsStore()
const { pickerAgents: availableAgents } = storeToRefs(teamAgentsStore)

// Agents added as members of the active team get a check-badge on their
// row in the picker dropdown — mirrors the indicator the Agents sidebar
// and the Navigation edit submenu render. `teamMembers` is already scoped
// to the current team, so we narrow to the agent rows and key by agentId
// for an O(1) per-row lookup.
const membershipStore = useMembershipStore()
const { teamMembers, currentUserRole } = storeToRefs(membershipStore)
const { currentUser } = storeToRefs(authStore)
const memberAgentIds = computed(
  () =>
    new Set(
      teamMembers.value
        .filter(isAgentMembership)
        .map((member) => member.agentId)
    )
)

const activeAgentId = computed<string | null>(
  () => botChat?.activeAgentId.value ?? null
)
const activeAgent = computed<ITeamAgent | null>(
  () => botChat?.activeAgent.value ?? null
)
const activeAgentStatus = computed<
  "active" | "disabled" | "archived" | "deleted" | null
>(() => botChat?.activeAgentStatus.value ?? null)
const hasAnyAgents = computed(() => availableAgents.value.length > 0)

// Partition selectable agents for the grouped picker: built-in presets
// vs. admin-authored custom agents. `isBuiltInAgentId` keys off the `_`
// id prefix — the same signal the removed per-item "Custom" badge used.
const builtInAgents = computed(() =>
  availableAgents.value.filter((agent) => isBuiltInAgentId(agent.id))
)
const customAgents = computed(() =>
  availableAgents.value.filter((agent) => getAgentSource(agent.id) === "custom")
)
const additionalAgentGroups = computed(() =>
  [
    {
      key: "connection",
      label: t("ai.agents.groupConnection"),
      agents: availableAgents.value.filter(
        (agent) => getAgentSource(agent.id) === "published"
      ),
    },
    {
      key: "custom",
      label: t("ai.agents.groupCustom"),
      agents: customAgents.value,
    },
  ].filter((group) => group.agents.length > 0)
)

/**
 * Whether to render the agents picker row at all. True when the team
 * has at least one selectable agent OR when the current chat has a
 * non-selectable (disabled / archived / deleted) agent pinned — the
 * row carries the status badge in that case so the user sees what's
 * happening even when there's nothing else to pick from.
 */
const showAgentsRow = computed(
  () =>
    hasAnyAgents.value ||
    phantomActiveAgent.value !== null ||
    activeAgentStatus.value === "deleted"
)

/**
 * The currently-selected agent might be disabled, archived, or
 * deleted — in which case it won't appear in `availableAgents`. We
 * still want to render a badge for it so the user sees what they
 * picked. This computed surfaces it as a "phantom" entry the picker
 * appends to the visible list. Returns null when the active agent
 * IS in `availableAgents` (no duplication needed) or when there's
 * no active agent at all.
 */
const phantomActiveAgent = computed<ITeamAgent | null>(() => {
  const agent = activeAgent.value
  if (!agent) return null
  if (availableAgents.value.some((a) => a.id === agent.id)) return null
  return agent
})

// Sentinel value for the "Default" option. Radio items need a
// non-empty string value, and `null` (clear back to the built-in
// persona) can't round-trip through reka-ui's string-keyed model — so we
// map null↔sentinel at the boundary. Double-underscore can't collide
// with real agent ids (built-ins use a single `_` prefix, e.g.
// `_researcher`).
const AGENT_DEFAULT_VALUE = "__default__"

// Drives the agent radio group. A phantom (disabled/archived/deleted)
// active agent keeps its id here even though it has no matching radio
// item — nothing shows as checked, but the menu trigger still renders
// its avatar.
const agentSelectValue = computed(
  () => activeAgentId.value ?? AGENT_DEFAULT_VALUE
)

const onAgentChange = (next: unknown): void => {
  if (!botChat) return
  if (isReadOnly.value) return
  if (typeof next !== "string") return
  if (next === AGENT_DEFAULT_VALUE) {
    botChat.selectAgent(null)
    return
  }
  // Allowlist guard mirroring onModeChange/onModelChange: only ids in the
  // selectable list are pickable. Phantom agents render in the trigger
  // but can't be re-selected — the only way out is Default or another
  // listed agent.
  if (!availableAgents.value.some((a) => a.id === next)) return
  botChat.selectAgent(next)
}

const agentAvatarSeed = (agent: ITeamAgent): string =>
  agent.avatarSeed.trim() || agent.name.trim() || agent.id

const inputPlaceholder = computed(() => {
  if (isActiveArchived.value) return t("ai.placeholderArchived")
  if (isReadOnly.value) return t("ai.placeholderReadOnly")
  return props.placeholder ?? t("ai.placeholder")
})

// Files can be sent on their own. The attached-document chip doesn't count:
// in the node inspector the current document is always attached, so it would
// enable Send on an empty box. An edit replaces text, so it still needs some.
const hasFilesToSend = computed(
  () =>
    hasSelectedAttachments.value ||
    hasPendingUploads.value ||
    (botChat?.pendingDriveImports.value.length ?? 0) > 0
)

const isDisabled = computed(() => {
  const hasText = userInput.value.trim().length > 0
  return (
    (!hasText && (!hasFilesToSend.value || !!editContext.value)) ||
    !canSend.value ||
    hasUnavailableAttachment.value
  )
})

// Stop: cancel the reply in flight. The server drops the turn, so the prompt
// comes back to the input to resend or change (a reply quote isn't restored).
let lastSentInput = ""
const handleStop = () => {
  if (!botChat?.isSending.value) return
  botChat.stopSending()
  if (!userInput.value.trim()) userInput.value = lastSentInput
}

const handleSend = async () => {
  if (isDisabled.value || !botChat) return
  stopDictation()
  lastSentInput = userInput.value
  // Edit-and-resend replaces an earlier bubble instead of appending a turn.
  const edit = editContext.value
  if (edit) {
    const edited = userInput.value
    userInput.value = ""
    botChat.editContext.value = null
    await botChat.editAndResend(edit.messageId, edited)
    return
  }
  // Fold the reply (if any) into the message as quoted context ahead of the
  // user's text. The server sees one message; no separate context field.
  const reply = replyContext.value
  const text = reply
    ? `${blockquote(reply)}\n\n${userInput.value}`
    : userInput.value

  // Brand-new chat with buffered uploads: mint a session id, stage each file's
  // bytes to it, and hand the refs to `sendMessage` so the first turn carries
  // them — the server writes the attachment docs + materializes the session in
  // the same call. If nothing stages successfully we fall back to a plain new
  // chat (per-file errors are toasted).
  // Drive picks (buffered by the inspector's Attachments tab) have no client
  // bytes to stage — only their ids ride along; the server fetches them.
  const driveFileIds = botChat.pendingDriveImports.value.map((d) => d.fileId)
  let sendOpts:
    | {
        newSessionId: string
        pendingAttachments: BotSessionPendingAttachment[]
        pendingDriveImports: string[]
      }
    | undefined
  if (
    (hasPendingUploads.value || driveFileIds.length > 0) &&
    !botChat.sessionId.value
  ) {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    if (teamId && workspaceId) {
      const newSessionId = generateId()
      const staged: BotSessionPendingAttachment[] = []
      for (const file of pendingUploadFiles.value) {
        try {
          staged.push(
            await stageBotSessionAttachmentBlob(
              { teamId, workspaceId, sessionId: newSessionId },
              file
            )
          )
        } catch (uploadError) {
          toast.error((uploadError as Error).message)
        }
      }
      if (staged.length > 0 || driveFileIds.length > 0) {
        sendOpts = {
          newSessionId,
          pendingAttachments: staged,
          pendingDriveImports: driveFileIds,
        }
      }
    }
  }

  userInput.value = ""
  // The reply is captured in `text` above; drop the banner now so it clears
  // in lockstep with the textarea.
  clearReply()
  // Names for the optimistic bubble's file chips: what actually rides this
  // turn (staged uploads, Drive picks, and the session files selected).
  const attachmentNames = [
    ...selectedAttachments.value.map((a) => a.name),
    ...(sendOpts?.pendingAttachments ?? []).map((a) => a.displayName),
    ...(sendOpts ? botChat.pendingDriveImports.value : []).map(
      (d) => d.displayName
    ),
  ]
  // Files ride only the message they were picked for: once sent they live in
  // that message in the chat history, where the model still sees them on later
  // turns. So the composer empties the moment Send is clicked, like the text.
  // `sendMessage` reads the selection before its first await, so clearing
  // right after the call can't drop a file from this turn.
  const restore = {
    selected: [...selectedAttachmentIds.value],
    uploads: pendingUploadFiles.value,
    drive: botChat.pendingDriveImports.value,
  }
  const sending = botChat.sendMessage(text, { ...sendOpts, attachmentNames })
  pendingUploadFiles.value = []
  botChat.pendingDriveImports.value = []
  botChat.clearAttachmentSelection()
  // A failed send rolls its message back, so the files come back for a retry.
  if (!(await sending)) {
    pendingUploadFiles.value = restore.uploads
    botChat.pendingDriveImports.value = restore.drive
    for (const id of restore.selected) botChat.toggleAttachmentSelection(id)
  }
}

// ── Reply context ────────────────────────────────────────────────────────────
//
// `AiChat` (sibling component) sets `replyContext` to the message being
// replied to. We render it as a dismissable banner above the textarea and
// fold it into the next send as a Markdown blockquote — so the model
// receives the quoted message as context ahead of the user's reply. The
// textarea stays clean (just what the user types); focus lands there when a
// reply is staged so they can start typing immediately.
const replyContext = computed(() => botChat?.replyContext.value ?? null)

// ── Edit context ─────────────────────────────────────────────────────────────
//
// `AiChat` sets `editContext` when the user edits one of their earlier
// bubbles. Prefill its text, focus, and show an "Editing" banner; `handleSend`
// routes through `editAndResend`. Cancel restores an empty composer.
const editContext = computed(() => botChat?.editContext.value ?? null)

// One-shot prefill (a user message branched into this chat): take the text,
// focus, and clear the request so it can't re-apply.
watch(
  () => botChat?.composerDraft.value ?? null,
  (draft) => {
    if (draft === null || !botChat) return
    userInput.value = draft
    botChat.composerDraft.value = null
    nextTick(() => inputRef.value?.focus())
  },
  // Also on mount, in case the chat switch remounted the composer.
  { immediate: true }
)
const cancelEdit = () => {
  if (botChat) botChat.editContext.value = null
  userInput.value = ""
  // The X button that had focus unmounts with the banner; hand focus back to
  // the composer so the caret lands in the (now empty) input, not stranded.
  nextTick(() => inputRef.value?.focus())
}
watch(editContext, (next) => {
  if (next === null) return
  userInput.value = next.text
  nextTick(() => inputRef.value?.focus())
})
const clearReply = () => {
  if (botChat) botChat.replyContext.value = null
}
watch(replyContext, (next) => {
  if (next === null) return
  nextTick(() => inputRef.value?.focus())
})

// Markdown blockquote: every line prefixed with "> " (empty lines keep the
// prefix so the quote renders as one contiguous block, not two paragraphs
// split at the gap). Folds the reply context into the outgoing message.
const blockquote = (text: string): string =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")

// ── Tool picker ──────────────────────────────────────────────────────────────
//
// Click the AI badge on top of the composer to expand a list of tools the
// bot can call. Picking one inserts that tool's example prompt into the
// textarea at the current caret (or appends to the end if the textarea
// hasn't been focused). The picker auto-collapses after a pick. Tool
// dispatch on the model side is driven by natural-language intent, not by
// any sigil syntax — that's why we insert a full sentence, not "/cmd".
//
// The visible catalog is filtered to match what the server will actually
// register for the upcoming turn — mirrors `pickChatTools` in
// `functions/src/bot.ts`, intersecting team-level and agent-level toggles
// so a badge never inserts a prompt the model has no tool to satisfy.

// Built-in tool install + enable resolves from the unified integrations store
// (catalog overlay). A built-in tool is active when its integration is
// installed AND enabled — the install + team-enable axes the old
// `installedBuiltInTools` map and `tools.<name>` toggle covered separately.
const integrationsStore = useIntegrationsStore()
const isBuiltInToolActive = (name: string): boolean => {
  const i = integrationsStore.toolIntegrations.find(
    (t) => t.source !== "custom" && t.sourceKey === name
  )
  return i ? i.installed && i.enabled : true
}

const teamCustomToolsStore = useTeamCustomToolsStore()
const { selectableTools: teamSelectableCustomTools } =
  storeToRefs(teamCustomToolsStore)

/**
 * Shared display shape for the composer's tool picker. Built-in
 * `BotToolDescriptor`s, node-CRUD `BotNodeToolDescriptor`s, and
 * admin-authored `ITeamCustomTool`s all funnel into this shape so the
 * picker renders a single uniform list. The `kind` discriminator partitions
 * the flat list into the three template groups ("Tools", "Content",
 * "Custom") without re-deriving from the source.
 */
interface ComposerToolEntry {
  /** Unique render key — wire-name for built-ins/node, doc id for custom. */
  key: string
  /** What the model invokes by — also what the user sees on the badge. */
  label: string
  description: string
  icon: Component
  /** Prompt text inserted into the textarea on pick. */
  example: string
  kind: "builtin" | "content" | "custom"
}

/**
 * Synthesize a sentence-opener for a custom tool's slash-menu example.
 * Mirrors the built-in catalog's "user fills in the rest" pattern
 * (e.g. `"Search the web for "`). We deliberately mention the tool
 * by name — admins author these and want them discoverable, unlike
 * built-ins where the design intentionally hides the wire-name from
 * users. A trailing space leaves the caret in a natural position for
 * the user to keep typing.
 */
const buildCustomToolExample = (tool: ITeamCustomTool): string => {
  const displayLabel = tool.displayName.trim() || tool.name
  return `Use ${displayLabel} to `
}

// ── Node-tool visibility gate ────────────────────────────────────────────────
//
// Mirrors `bot.ts`'s `nodeWriteEnabled` / `nodeReadEnabled` (see lines
// ~1985–2036 in `functions/src/bot.ts`). Two layers stacked:
//
//   1. Security — membership × capability. BOTH the active agent AND the
//      current user must be team members with the relevant capability
//      (`MANAGE_WORKSPACE_CONTENT` for write, `READ_WORKSPACE` for read).
//      `null` role short-circuits `can()` to `false`, so a non-member
//      agent / non-member user keeps the gate closed automatically.
//   2. Feature toggle — team-wide AND per-agent `manageContent` /
//      `readContent` switches. Missing keys default to `true` (the
//      `!== false` check) to match the server's opt-out convention.
//
// Default persona (no active agent) gets nothing: the server-side
// agent-capability check is `!!activeAgent && can(...)`. We mirror that
// by gating the agent role on `activeAgent.value` being non-null.
//
// The activeAgentMembershipRole resolves on-demand from the membership
// store, so a freshly-added agent membership flips the gate live as the
// store updates.
const activeAgentMembershipRole = computed(() => {
  const agentId = activeAgentId.value
  if (!agentId) return null
  const row = teamMembers.value
    .filter(isAgentMembership)
    .find((member) => member.agentId === agentId)
  return row?.role ?? null
})

const nodeWriteEnabled = computed(() => {
  if (!activeAgent.value) return false
  const userCan = can(
    currentUser.value,
    Capabilities.MANAGE_WORKSPACE_CONTENT,
    {
      scope: "workspace",
      teamRole: currentUserRole.value,
    }
  )
  const agentCan = can(
    activeAgent.value.id,
    Capabilities.MANAGE_WORKSPACE_CONTENT,
    { scope: "workspace", teamRole: activeAgentMembershipRole.value }
  )
  if (!userCan || !agentCan) return false
  // No team-wide switch — membership (MANAGE_WORKSPACE_CONTENT) is the
  // team-level authorization; the per-agent toggle is the only feature flag,
  // mirroring `nodeWriteEnabled` on the server.
  if (activeAgent.value.tools.manageContent === false) return false
  return true
})

const nodeReadEnabled = computed(() => {
  if (!activeAgent.value) return false
  const userCan = can(currentUser.value, Capabilities.READ_WORKSPACE, {
    scope: "workspace",
    teamRole: currentUserRole.value,
  })
  const agentCan = can(activeAgent.value.id, Capabilities.READ_WORKSPACE, {
    scope: "workspace",
    teamRole: activeAgentMembershipRole.value,
  })
  if (!userCan || !agentCan) return false
  // Read has no team-wide switch (unlike write's `manageContent`); the
  // per-agent toggle is the only feature gate, mirroring `nodeReadEnabled`
  // on the server.
  if (activeAgent.value.tools.readContent === false) return false
  return true
})

const availableTools = computed<readonly ComposerToolEntry[]>(() => {
  const agentTools = activeAgent.value?.tools
  const agentCustomToolOverrides = activeAgent.value?.customTools
  const entries: ComposerToolEntry[] = []

  // Built-ins — installed + enabled (unified integrations state) intersected
  // with the active agent's per-tool toggle, mirroring server dispatch.
  for (const tool of BOT_TOOL_CATALOG) {
    if (!isBuiltInToolActive(tool.name)) continue
    if (agentTools && agentTools[tool.name] === false) continue
    entries.push({
      key: tool.name,
      label: tool.label,
      description: tool.description,
      icon: tool.icon,
      example: tool.example,
      kind: "builtin",
    })
  }

  // Node-CRUD tools — registered server-side as two independently-gated
  // blocks (`NODE_READ_TOOLS` / `NODE_WRITE_TOOLS` in `botNodeTools.ts`).
  // A read-only agent only sees `readNode`; an editor agent sees the
  // whole set. When neither gate holds (e.g. default persona, non-member
  // agent, or toggles off) the catalog contributes nothing here and the
  // group's `v-if` in the template hides the section entirely.
  const writeOk = nodeWriteEnabled.value
  const readOk = nodeReadEnabled.value
  if (writeOk || readOk) {
    for (const tool of BOT_NODE_TOOL_CATALOG) {
      if (tool.kind === "read" && !readOk) continue
      if (tool.kind === "write" && !writeOk) continue
      entries.push({
        key: tool.name,
        label: tool.label,
        description: tool.description,
        icon: tool.icon,
        example: tool.example,
        kind: "content",
      })
    }
  }

  // Custom tools — `selectableTools` already filters by the team-wide
  // `customTools` gate + per-tool `enabled && !archivedAt`. Layer the
  // per-agent override on top here so the picker mirrors what the
  // dispatcher would actually register on the next send. Missing keys
  // default to enabled (`!== false`), matching the opt-out convention
  // shared with built-in toggles.
  for (const tool of teamSelectableCustomTools.value) {
    if (
      agentCustomToolOverrides &&
      agentCustomToolOverrides[tool.id] === false
    ) {
      continue
    }
    entries.push({
      key: tool.id,
      label: tool.displayName.trim() || tool.name,
      description: tool.description,
      icon: IconAsterisk,
      example: buildCustomToolExample(tool),
      kind: "custom",
    })
  }

  return entries
})

// Split the flat tool list into built-in / node-CRUD / admin-authored
// custom for the grouped dropdown. The `kind` discriminator was set when
// each entry was pushed into `availableTools`, so this is a cheap
// partition.
const builtInTools = computed(() =>
  availableTools.value.filter((tool) => tool.kind === "builtin")
)
const contentTools = computed(() =>
  availableTools.value.filter((tool) => tool.kind === "content")
)
const customTools = computed(() =>
  availableTools.value.filter((tool) => tool.kind === "custom")
)

const toolsOpen = ref(false)

const insertToolPrompt = (tool: ComposerToolEntry) => {
  if (inputRef.value) inputRef.value.insertText(tool.example)
  else userInput.value = `${userInput.value}${tool.example}`
  // The menu auto-closes on item select; `toolsOpen` syncs back via
  // `v-model:open`, so no manual close is needed here.
}

// Keep the caret in the textarea after picking a tool. reka-ui restores
// focus to the trigger button when the menu closes; we prevent that so
// `insertToolPrompt`'s `el.focus()` wins and the user can keep typing
// right where the example prompt was inserted.
const onToolMenuCloseAutoFocus = (event: Event) => {
  event.preventDefault()
}
</script>

<template>
  <!-- One nesting chain, measured from the outside in:
       - p-3: 12px off the 22px panel corner, past half its radius, so the
         panel doesn't set the composer's radius (8px in, it would need 14px
         and couldn't hold the round buttons).
       - rounded-overlay (22px) with every child 10px in (9px padding + the
         1px border): 24px buttons nest exactly (12 + 10), the attachment
         chip is 22 - 10 = 12px, and its icon tile 5px further in is 7px.
       - The attachment row adds py-1 and the toolbar row centres 24px
         buttons in 32px, so those addons pad 5px to land on the same 10px.
       - Between rows the same 10px: the addons drop their padding on the
         side facing the text, and the editor pads 6px (4px from the chip
         row + 6, and 6 + the toolbar's 4px). -->
  <div class="container mx-auto max-w-4xl p-3">
    <InputGroup class="rounded-overlay!">
      <ComposerMarkdownInput
        ref="inputRef"
        v-model="userInput"
        :placeholder="inputPlaceholder"
        :disabled="isSending || isReadOnly"
        @submit="handleSend"
      />
      <InputGroupAddon
        v-if="showConnectionConsent"
        align="block-start"
        class="px-[9px] pt-[9px] pb-1"
      >
        <Item variant="muted" size="xs" class="rounded-in-overlay/2.5! w-full">
          <ItemContent>
            <ItemTitle>
              {{
                usesMyConnections
                  ? t("ai.connectionConsent.onTitle")
                  : t("ai.connectionConsent.offTitle")
              }}
            </ItemTitle>
            <ItemDescription>
              {{
                usesMyConnections
                  ? t("ai.connectionConsent.onDescription")
                  : t("ai.connectionConsent.offDescription")
              }}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <InputGroupButton
              v-if="usesMyConnections"
              size="xs"
              :disabled="isSending"
              @click="botChat?.setUseMyConnections(false)"
            >
              {{ t("ai.connectionConsent.turnOff") }}
            </InputGroupButton>
            <InputGroupButton
              v-else
              size="xs"
              :disabled="isSending"
              @click="confirmConnectionsOpen = true"
            >
              {{ t("ai.connectionConsent.turnOn") }}
            </InputGroupButton>
          </ItemActions>
        </Item>
      </InputGroupAddon>
      <InputGroupAddon
        v-if="editContext"
        align="block-start"
        class="px-[9px] pt-[9px] pb-1"
      >
        <Item variant="muted" size="xs" class="rounded-in-overlay/2.5! w-full">
          <ItemMedia variant="icon">
            <IconPencil />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{{ t("ai.editingMessage") }}</ItemTitle>
            <ItemDescription>{{ t("ai.editingMessageHint") }}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger as-child>
                  <InputGroupButton
                    :aria-label="t('actions.cancel')"
                    size="icon-xs"
                    :disabled="isSending"
                    @click="cancelEdit"
                  >
                    <IconX />
                  </InputGroupButton>
                </TooltipTrigger>
                <TooltipContent>{{ t("actions.cancel") }}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </ItemActions>
        </Item>
      </InputGroupAddon>
      <InputGroupAddon
        v-if="replyContext"
        align="block-start"
        class="px-[9px] pt-[9px] pb-1"
      >
        <Item variant="muted" size="xs" class="rounded-in-overlay/2.5! w-full">
          <ItemMedia variant="icon">
            <IconReply />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{{ t("ai.replyingTo") }}</ItemTitle>
            <ItemDescription>{{ replyContext }}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger as-child>
                  <InputGroupButton
                    :aria-label="t('actions.cancel')"
                    size="icon-xs"
                    :disabled="isSending"
                    @click="clearReply"
                  >
                    <IconX />
                  </InputGroupButton>
                </TooltipTrigger>
                <TooltipContent>{{ t("actions.cancel") }}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </ItemActions>
        </Item>
      </InputGroupAddon>
      <InputGroupAddon
        v-if="
          hasAttachedNodes ||
          hasSelectedAttachments ||
          hasPendingUploads ||
          hasPendingDriveImports
        "
        align="block-start"
        class="px-[9px] pt-[5px] pb-0"
      >
        <AttachmentGroup class="w-full">
          <template v-if="hasAttachedNodes">
            <Attachment
              v-for="node in attachedNodeDetails"
              :key="`${node.scope}:${node.nodeId}`"
              size="xs"
              :state="node.status === 'deleted' ? 'error' : 'done'"
            >
              <AttachmentMedia>
                <Component
                  :is="node.type === 'folder' ? IconFolder : IconFile"
                />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle
                  v-if="node.status === 'deleted'"
                  class="italic"
                >
                  {{ t("ai.attachedNodeDeleted") }}
                </AttachmentTitle>
                <template v-else>
                  <AttachmentTitle>{{ node.name }}</AttachmentTitle>
                  <AttachmentDescription v-if="node.status === 'archived'">
                    {{ t("ai.attachedNodeArchived") }}
                  </AttachmentDescription>
                  <AttachmentDescription v-else>
                    {{ node.scope }}
                  </AttachmentDescription>
                </template>
              </AttachmentContent>
              <AttachmentActions>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <AttachmentAction
                        :disabled="isReadOnly || isSending"
                        :aria-label="
                          t(
                            'ai.detachContextNode',
                            { name: node.name },
                            node.name
                          )
                        "
                        @click="
                          detachAttachedNode({
                            scope: node.scope,
                            nodeId: node.nodeId,
                          })
                        "
                      >
                        <IconX />
                      </AttachmentAction>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t(
                          "ai.detachContextNode",
                          { name: node.name },
                          node.name
                        )
                      }}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </AttachmentActions>
            </Attachment>
          </template>
          <template v-if="hasSelectedAttachments">
            <Attachment
              v-for="att in selectedAttachments"
              :key="`att:${att.id}`"
              size="xs"
            >
              <AttachmentMedia>
                <IconUpload />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{{ att.name }}</AttachmentTitle>
                <AttachmentDescription>File</AttachmentDescription>
              </AttachmentContent>
              <AttachmentActions>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <AttachmentAction
                        :disabled="isReadOnly || isSending"
                        :aria-label="
                          t('ai.detachAttachment', { name: att.name }, att.name)
                        "
                        @click="deselectAttachment(att.id)"
                      >
                        <IconX />
                      </AttachmentAction>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t("ai.detachAttachment", { name: att.name }, att.name)
                      }}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </AttachmentActions>
            </Attachment>
          </template>
          <template v-if="hasPendingUploads">
            <Attachment
              v-for="(file, index) in pendingUploadFiles"
              :key="`pending:${index}:${file.name}`"
              size="xs"
              state="idle"
            >
              <AttachmentMedia>
                <IconUpload />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{{ file.name }}</AttachmentTitle>
                <AttachmentDescription>
                  {{
                    t("components.sessionAttachments.pendingUploadMeta", {
                      size: formatAttachmentSize(file.size),
                    })
                  }}
                </AttachmentDescription>
              </AttachmentContent>
              <AttachmentActions>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <AttachmentAction
                        :disabled="isReadOnly || isSending"
                        :aria-label="
                          t(
                            'ai.detachAttachment',
                            { name: file.name },
                            file.name
                          )
                        "
                        @click="removePendingUpload(index)"
                      >
                        <IconX />
                      </AttachmentAction>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t("ai.detachAttachment", { name: file.name }, file.name)
                      }}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </AttachmentActions>
            </Attachment>
          </template>
          <template v-if="hasPendingDriveImports">
            <Attachment
              v-for="(file, index) in pendingDriveImports"
              :key="`drive:${index}:${file.fileId}`"
              size="xs"
              state="idle"
            >
              <AttachmentMedia>
                <IconLogosGoogleDrive />
              </AttachmentMedia>
              <AttachmentContent>
                <AttachmentTitle>{{ file.displayName }}</AttachmentTitle>
                <AttachmentDescription>
                  {{ t("components.sessionAttachments.pendingDriveMeta") }}
                </AttachmentDescription>
              </AttachmentContent>
              <AttachmentActions>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <AttachmentAction
                        :disabled="isReadOnly || isSending"
                        :aria-label="
                          t(
                            'ai.detachAttachment',
                            { name: file.displayName },
                            file.displayName
                          )
                        "
                        @click="removePendingDriveImport(index)"
                      >
                        <IconX />
                      </AttachmentAction>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t(
                          "ai.detachAttachment",
                          { name: file.displayName },
                          file.displayName
                        )
                      }}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </AttachmentActions>
            </Attachment>
          </template>
        </AttachmentGroup>
      </InputGroupAddon>
      <InputGroupAddon align="block-end" class="px-[9px] pt-0 pb-[5px]">
        <TooltipProvider>
          <Tooltip>
            <DropdownMenu>
              <TooltipTrigger as-child>
                <DropdownMenuTrigger as-child>
                  <InputGroupButton
                    :aria-label="t('ai.attachContent')"
                    variant="outline"
                    size="icon-xs"
                    :disabled="!canOpenAttachSheet && !canUploadFiles"
                  >
                    <IconPlus />
                  </InputGroupButton>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{{ t("ai.attachContent") }}</TooltipContent>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  :disabled="!canUploadFiles"
                  data-hotkey="u"
                  @select="triggerSessionUpload"
                >
                  <IconUpload />
                  {{ t("ai.uploadFiles") }}
                  <DropdownMenuShortcut>U</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem
                  :disabled="!canOpenAttachSheet"
                  data-hotkey="c"
                  @select="attachSheetOpen = true"
                >
                  <IconAtSign />
                  {{ t("ai.attachContext") }}
                  <DropdownMenuShortcut>C</DropdownMenuShortcut>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </Tooltip>
        </TooltipProvider>
        <Sheet v-model:open="attachSheetOpen">
          <SheetContent
            class="rounded-surface m-2 mt-[calc(var(--spacing-titlebar-height,0px)+(--spacing(2)))] h-auto! gap-0 overflow-clip border"
          >
            <SheetHeader>
              <SheetTitle>{{ t("ai.attachContext") }}</SheetTitle>
              <SheetDescription>
                {{ t("ai.attachContextDescription") }}
              </SheetDescription>
            </SheetHeader>
            <ScrollContainer>
              <Tabs
                v-if="currentTeamId && currentWorkspaceId"
                class="gap-0"
                :model-value="activeAttachScope"
                @update:model-value="updateActiveAttachScope"
              >
                <TabsList class="bg-input/50 h-control! m-2 p-0">
                  <TabsTrigger
                    value="code"
                    class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
                  >
                    {{ t("ai.scopeCode") }}
                  </TabsTrigger>
                  <TabsTrigger
                    value="write"
                    class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
                  >
                    {{ t("ai.scopeWrite") }}
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="code">
                  <Sidebar collapsible="none" class="w-full">
                    <SidebarContent>
                      <ScrollContainer>
                        <FileTree
                          :team-id="currentTeamId"
                          :workspace-id="currentWorkspaceId"
                          :scope="'code'"
                          selection-mode="multiple"
                          :selection="codeAttachedIds"
                          @select="handleAttachNodeSelect('code', $event)"
                        />
                      </ScrollContainer>
                    </SidebarContent>
                  </Sidebar>
                </TabsContent>
                <TabsContent value="write">
                  <Sidebar collapsible="none" class="w-full">
                    <SidebarContent>
                      <ScrollContainer>
                        <FileTree
                          :team-id="currentTeamId"
                          :workspace-id="currentWorkspaceId"
                          :scope="'write'"
                          selection-mode="multiple"
                          :selection="writeAttachedIds"
                          @select="handleAttachNodeSelect('write', $event)"
                        />
                      </ScrollContainer>
                    </SidebarContent>
                  </Sidebar>
                </TabsContent>
              </Tabs>
              <div v-else class="text-muted-foreground p-4 text-xs">
                {{ t("ai.attachContextNoWorkspace") }}
              </div>
              <div class="text-muted-foreground p-4 text-xs">
                {{
                  t("ai.attachContextCount", {
                    count: attachedNodes.length,
                    max: BOT_CHAT_MAX_ATTACHED_NODES,
                  })
                }}
              </div>
            </ScrollContainer>
            <SheetFooter>
              <Button @click="attachSheetOpen = false">
                {{ t("actions.done") }}
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
        <TooltipProvider>
          <Tooltip>
            <DropdownMenu v-model:open="toolsOpen">
              <TooltipTrigger as-child>
                <DropdownMenuTrigger as-child>
                  <Button
                    :aria-label="
                      toolsOpen ? t('ai.hideTools') : t('ai.showTools')
                    "
                    variant="ghost"
                    size="icon-xs"
                  >
                    <IconAi />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>
                {{ toolsOpen ? t("ai.hideTools") : t("ai.showTools") }}
              </TooltipContent>
              <DropdownMenuContent
                v-if="availableTools.length > 0"
                @close-auto-focus="onToolMenuCloseAutoFocus"
              >
                <DropdownMenuGroup v-if="builtInTools.length > 0">
                  <DropdownMenuLabel>
                    {{ t("ai.tools.groupBuiltIn") }}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    v-for="tool in builtInTools"
                    :key="tool.key"
                    :disabled="isReadOnly"
                    @select="insertToolPrompt(tool)"
                  >
                    <Component :is="tool.icon" />
                    {{ tool.label }}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <!--
                    Node-CRUD tools — only render when the active agent is
                    a content-capable team member (mirrors `pickChatTools`
                    in `functions/src/bot.ts`). Read-only agents get the
                    READ entry; full editors get the WRITE entries too.
                  -->
                <template v-if="contentTools.length > 0">
                  <DropdownMenuSeparator v-if="builtInTools.length > 0" />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {{ t("ai.tools.groupContent") }}
                    </DropdownMenuLabel>
                    <DropdownMenuItem
                      v-for="tool in contentTools"
                      :key="tool.key"
                      :disabled="isReadOnly"
                      @select="insertToolPrompt(tool)"
                    >
                      <Component :is="tool.icon" />
                      {{ tool.label }}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </template>
                <template v-if="customTools.length > 0">
                  <DropdownMenuSeparator
                    v-if="builtInTools.length > 0 || contentTools.length > 0"
                  />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>
                      {{ t("ai.tools.groupCustom") }}
                    </DropdownMenuLabel>
                    <!--
                        Custom tools render the wire-name in a monospace
                        span — a cue that this is an identifier the model
                        invokes by, vs. built-ins whose labels are prose.
                      -->
                    <DropdownMenuItem
                      v-for="tool in customTools"
                      :key="tool.key"
                      :disabled="isReadOnly"
                      @select="insertToolPrompt(tool)"
                    >
                      <Component :is="tool.icon" />
                      {{ tool.label }}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </template>
              </DropdownMenuContent>
            </DropdownMenu>
          </Tooltip>
        </TooltipProvider>
        <BotUsageCounter />
        <!--
          Agent selector — one menu consolidating the chat's per-send
          knobs. The trigger reflects the active persona (avatar, or the
          default bot icon); the content nests Agent / Mode / Model as
          submenus so the composer carries a single picker. Picking
          "Default" clears back to the built-in persona. The Agent
          submenu renders only when the team has a selectable agent OR
          the chat is pinned to a non-selectable (disabled / archived /
          deleted) one — otherwise it would offer nothing but "Default",
          which is noise.
        -->
        <!--
          Nesting order matters here: `DropdownMenu` must be the INNERMOST
          popper root (inside `Tooltip`), with both triggers and both
          content nodes under it — reka-ui poppers resolve their anchor
          from the nearest popper root, and `Tooltip` is popper-based too.
          With `DropdownMenu` outside `Tooltip`, the menu trigger's anchor
          registers against the tooltip's root while the menu content
          reads the dropdown's root, and the menu opens positioned
          off-screen. Mirrors the attach (+) menu above.
        -->
        <TooltipProvider>
          <Tooltip>
            <DropdownMenu>
              <TooltipTrigger as-child>
                <DropdownMenuTrigger as-child>
                  <InputGroupButton
                    variant="ghost"
                    size="icon-xs"
                    :disabled="isReadOnly"
                    :aria-label="t('ai.configuration')"
                  >
                    <!-- Icon/avatar only — name hidden. -->
                    <AppAvatar
                      v-if="activeAgentId !== null && activeAgent"
                      variant="beam"
                      :name="agentAvatarSeed(activeAgent)"
                      class="size-4"
                    />
                    <IconBot v-else />
                  </InputGroupButton>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{{ t("ai.configuration") }}</TooltipContent>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      {{ t("ai.permissions.label") }}
                      <DropdownMenuShortcut class="tracking-normal">
                        {{ t(`ai.permissions.${toolPermissionMode}.label`) }}
                      </DropdownMenuShortcut>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent class="w-80">
                      <DropdownMenuRadioGroup
                        :model-value="toolPermissionMode"
                        @update:model-value="onToolPermissionModeChange"
                      >
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>
                            {{ t("ai.permissions.scope") }}
                          </DropdownMenuLabel>
                          <DropdownMenuRadioItem
                            v-for="permission in BOT_TOOL_PERMISSION_MODES"
                            :key="permission"
                            :value="permission"
                            :disabled="isSending || isReadOnly"
                          >
                            <Item size="xs" class="p-0">
                              <ItemContent>
                                <ItemTitle>
                                  {{ t(`ai.permissions.${permission}.label`) }}
                                </ItemTitle>
                                <ItemDescription>
                                  {{
                                    t(
                                      `ai.permissions.${permission}.description`
                                    )
                                  }}
                                </ItemDescription>
                              </ItemContent>
                            </Item>
                          </DropdownMenuRadioItem>
                        </DropdownMenuGroup>
                      </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuGroup>
                <DropdownMenuSub v-if="showAgentsRow">
                  <DropdownMenuSubTrigger class="[&>svg:last-child]:ml-0">
                    {{ t("ai.agents.label") }}
                    <DropdownMenuShortcut class="tracking-normal">
                      {{ activeAgent?.name ?? t("ai.agents.default") }}
                    </DropdownMenuShortcut>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      :model-value="agentSelectValue"
                      @update:model-value="onAgentChange"
                    >
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>
                          {{ t("ai.agents.groupBuiltIn") }}
                        </DropdownMenuLabel>
                        <DropdownMenuRadioItem :value="AGENT_DEFAULT_VALUE">
                          <Item size="xs" class="p-0">
                            <ItemMedia variant="icon">
                              <IconBot />
                            </ItemMedia>
                            <ItemContent>
                              <ItemTitle>{{
                                t("ai.agents.default")
                              }}</ItemTitle>
                              <ItemDescription class="text-xs">
                                {{ t("ai.agents.defaultTooltip") }}
                              </ItemDescription>
                            </ItemContent>
                          </Item>
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem
                          v-for="agent in builtInAgents"
                          :key="agent.id"
                          :value="agent.id"
                        >
                          <Item size="xs" class="p-0">
                            <ItemMedia variant="icon">
                              <AppAvatar
                                variant="beam"
                                :name="agentAvatarSeed(agent)"
                                class="size-4"
                              />
                            </ItemMedia>
                            <ItemContent>
                              <ItemTitle>{{ agent.name }}</ItemTitle>
                              <ItemDescription
                                v-if="agent.description"
                                class="text-xs"
                              >
                                {{ agent.description }}
                              </ItemDescription>
                            </ItemContent>
                            <ItemActions v-if="memberAgentIds.has(agent.id)">
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger as-child>
                                    <span>
                                      <IconBadgeCheck />
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent side="right">
                                    {{ t("ai.agents.teamMember") }}
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            </ItemActions>
                          </Item>
                        </DropdownMenuRadioItem>
                      </DropdownMenuGroup>
                      <template
                        v-for="group in additionalAgentGroups"
                        :key="group.key"
                      >
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>
                            {{ group.label }}
                          </DropdownMenuLabel>
                          <DropdownMenuRadioItem
                            v-for="agent in group.agents"
                            :key="agent.id"
                            :value="agent.id"
                          >
                            <Item size="xs" class="p-0">
                              <ItemMedia variant="icon">
                                <AppAvatar
                                  variant="beam"
                                  :name="agentAvatarSeed(agent)"
                                  class="size-4"
                                />
                              </ItemMedia>
                              <ItemContent>
                                <ItemTitle>{{ agent.name }}</ItemTitle>
                                <ItemDescription
                                  v-if="agent.description"
                                  class="text-xs"
                                >
                                  {{ agent.description }}
                                </ItemDescription>
                              </ItemContent>
                              <ItemActions v-if="memberAgentIds.has(agent.id)">
                                <TooltipProvider>
                                  <Tooltip>
                                    <TooltipTrigger as-child>
                                      <span>
                                        <IconBadgeCheck />
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent side="right">
                                      {{ t("ai.agents.teamMember") }}
                                    </TooltipContent>
                                  </Tooltip>
                                </TooltipProvider>
                              </ItemActions>
                            </Item>
                          </DropdownMenuRadioItem>
                        </DropdownMenuGroup>
                      </template>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger class="[&>svg:last-child]:ml-0">
                    {{ t("ai.mode") }}
                    <DropdownMenuShortcut class="tracking-normal">
                      {{ modeLabel(mode) }}
                    </DropdownMenuShortcut>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      :model-value="mode"
                      @update:model-value="onModeChange"
                    >
                      <DropdownMenuRadioItem
                        v-for="option in modeOptions"
                        :key="option.value"
                        :value="option.value"
                      >
                        <Item size="xs" class="p-0">
                          <ItemContent>
                            <ItemTitle>{{ modeLabel(option.value) }}</ItemTitle>
                            <ItemDescription class="text-xs">
                              {{ option.shortDescription }}
                            </ItemDescription>
                          </ItemContent>
                        </Item>
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger class="[&>svg:last-child]:ml-0">
                    {{ t("ai.model") }}
                    <DropdownMenuShortcut class="tracking-normal">
                      {{ activeModel.name }}
                    </DropdownMenuShortcut>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      :model-value="model"
                      @update:model-value="onModelChange"
                    >
                      <template
                        v-for="(group, groupIndex) in availableModelsByProvider"
                        :key="group.id"
                      >
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>{{
                            group.name
                          }}</DropdownMenuLabel>
                          <DropdownMenuRadioItem
                            v-for="entry in group.models"
                            :key="entry.id"
                            :value="entry.id"
                          >
                            <Item size="xs" class="p-0">
                              <ItemContent>
                                <ItemTitle>
                                  {{ entry.name }}
                                  <Badge
                                    v-if="entry.badge"
                                    variant="secondary"
                                    class="text-xs"
                                  >
                                    {{ entry.badge }}
                                  </Badge>
                                </ItemTitle>
                                <ItemDescription class="text-xs">
                                  {{ entry.description }}
                                </ItemDescription>
                              </ItemContent>
                            </Item>
                          </DropdownMenuRadioItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator
                          v-if="
                            groupIndex < availableModelsByProvider.length - 1
                          "
                        />
                      </template>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSub v-if="activeModel.supportsEffort">
                  <DropdownMenuSubTrigger class="[&>svg:last-child]:ml-0">
                    {{ t("ai.effort") }}
                    <DropdownMenuShortcut class="tracking-normal">
                      {{ effort ? effortLabel(effort) : t("ai.effortDefault") }}
                    </DropdownMenuShortcut>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      :model-value="effortSelectValue"
                      @update:model-value="onEffortChange"
                    >
                      <DropdownMenuRadioItem :value="EFFORT_DEFAULT_VALUE">
                        <Item size="xs" class="p-0">
                          <ItemContent>
                            <ItemTitle>{{ t("ai.effortDefault") }}</ItemTitle>
                            <ItemDescription class="text-xs">
                              {{ t("ai.effortDefaultDescription") }}
                            </ItemDescription>
                          </ItemContent>
                        </Item>
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem
                        v-for="option in effortOptions"
                        :key="option.value"
                        :value="option.value"
                      >
                        <Item size="xs" class="p-0">
                          <ItemContent>
                            <ItemTitle>
                              {{ effortLabel(option.value) }}
                            </ItemTitle>
                            <ItemDescription class="text-xs">
                              {{ option.shortDescription }}
                            </ItemDescription>
                          </ItemContent>
                        </Item>
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuContent>
            </DropdownMenu>
          </Tooltip>
        </TooltipProvider>
        <Separator orientation="vertical" class="my-2" />
        <TooltipProvider v-if="isDictationAvailable">
          <Tooltip>
            <TooltipTrigger as-child>
              <InputGroupButton
                :aria-label="
                  isDictating ? t('ai.dictateStop') : t('ai.dictate')
                "
                variant="ghost"
                size="icon-xs"
                :class="isDictating ? 'text-destructive animate-pulse' : ''"
                :disabled="isReadOnly || isSending"
                :aria-pressed="isDictating"
                @click="toggleDictation"
              >
                <IconMic :weight="isDictating ? 'duotone' : 'regular'" />
              </InputGroupButton>
            </TooltipTrigger>
            <TooltipContent>
              {{ isDictating ? t("ai.dictateStop") : t("ai.dictate") }}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <TooltipProvider>
          <Tooltip v-if="isSending">
            <TooltipTrigger as-child>
              <InputGroupButton
                size="icon-xs"
                :aria-label="t('ai.stopReply')"
                @click="handleStop"
              >
                <IconSquare />
              </InputGroupButton>
            </TooltipTrigger>
            <TooltipContent>{{ t("ai.stopReply") }}</TooltipContent>
          </Tooltip>
          <Tooltip v-else>
            <TooltipTrigger as-child>
              <InputGroupButton
                :aria-label="t('actions.send')"
                variant="default"
                size="icon-xs"
                :disabled="isDisabled"
                @click="handleSend"
              >
                <IconArrowUp />
              </InputGroupButton>
            </TooltipTrigger>
            <TooltipContent>{{ t("actions.send") }}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </InputGroupAddon>
    </InputGroup>
    <ConfirmAction
      v-model:open="confirmConnectionsOpen"
      :title="t('ai.connectionConsent.confirmTitle')"
      :description="t('ai.connectionConsent.confirmDescription')"
      :action-label="t('ai.connectionConsent.confirmAction')"
      :on-confirm="() => botChat?.setUseMyConnections(true)"
    />
  </div>
</template>
