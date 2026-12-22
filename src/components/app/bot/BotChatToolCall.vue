<script lang="ts" setup>
/**
 * BotChatToolCall — renders one tool invocation segment from an agent
 * message. The shared Trace components show the tool name, lifecycle status,
 * and expandable details; the body switches between per-tool presentations
 * based on `tool.name`, with a JSON fallback for tools we don't have a
 * dedicated view for.
 *
 * State branches:
 *
 *   1. Interrupt (`isInterrupt`) — an `askQuestion`, with two sub-states by
 *      position. LIVE (`isLiveInterrupt`, the conversation tail) pauses the
 *      chat and renders the question as a shadcn Questionnaire (choices +
 *      optional free-form input under one "answer" item); submitting calls
 *      `respondToInterrupt` to resume. ABANDONED (`isAbandonedInterrupt`, no
 *      longer the tail because the user sent another message) renders the
 *      question read-only as a collapsed historical card — resuming a
 *      superseded interrupt would fail.
 *
 *   2. Resolved interrupt (askQuestion with `output` set):
 *      The user answered an `askQuestion`. Detected by tool NAME +
 *      presence of output — NOT the `isInterrupt` flag, which the
 *      server drops the instant an answer lands. Renders the question
 *      with the chosen answer highlighted, instead of dumping it
 *      through the generic fallback view.
 *
 *   3. Running (`output === undefined`, no interrupt):
 *      A normal tool is executing on the server. The trace title shimmers
 *      above a brief waiting message in the body. In practice this state is
 *      brief — execution is fast.
 *
 *   4. Done with a dedicated renderer (`output` set, `tool.name`
 *      matches one of our known tools): renders a tool-specific
 *      result (dice, search results, summary, …). Every done-state
 *      branch shares ONE anatomy — an optional
 *      `CardHeader` echoing the call's input/query (shown only when
 *      the tool took one; the trigger already names the tool), a
 *      `CardContent` body, and an optional `CardFooter` for
 *      metadata — so the cards read uniformly regardless of tool.
 *
 *   5. Done with no dedicated renderer (`output` set, unknown
 *      `tool.name`): falls back to a generic preview (a recognized
 *      text field as markdown, else a JSON dump) so brand-new tools
 *      added to the server still render something reasonable before
 *      the UI catches up.
 *
 * The result body is collapsible so a chat with several tool calls
 * doesn't dominate the message column. Default state: collapsed while
 * running; open only for a live interrupt awaiting user input, and
 * collapsed once complete. Result content
 * stays inline beneath its trace row rather than adding another
 * card surface inside the chat bubble.
 *
 * Each tool's typed accessor (`diceOutput`, `searchOutput`, …) is a
 * defensive narrower — it returns `null` if the model's payload
 * doesn't match the expected shape, in which case the template falls
 * through to the generic JSON view rather than crashing.
 */
import type { QuestionnaireItemDefinition } from "@/components/ui/questionnaire"
import {
  BotChatContextKey,
  type BotChatToolCall,
} from "@/composables/useBotChat"
import { botToolIcon, botToolLabel } from "@/data/botTools"
import {
  IconArrowUpRight,
  IconAsterisk,
  IconBot,
  IconCheck,
  IconCircleHelp,
  IconDices,
  IconFileText,
  IconFolder,
  IconGlobe,
  IconSearch,
  IconTriangleAlert,
} from "@/data/icons"
import { diffHunks, diffLines, type DiffLine } from "@/helpers/lineDiff"
import { useAuthStore } from "@/stores/authStore"
import { GENUI_TOOL_NAME } from "@lectornaut/shared/genui"
import { useFileTreeStore } from "@/stores/fileTreeStore"
import { useTeamAgentsStore } from "@/stores/teamAgentsStore"
import { useTeamCustomToolsStore } from "@/stores/teamCustomToolsStore"
import {
  CONNECTION_TOOL_NAMES,
  delegateToolName,
} from "@lectornaut/shared/domain"
import {
  GITHUB_WRITE_TOOL_NAMES,
  GOOGLE_CALENDAR_WRITE_TOOL_NAMES,
  GOOGLE_DRIVE_WRITE_TOOL_NAMES,
  GOOGLE_GMAIL_WRITE_TOOL_NAMES,
} from "@lectornaut/shared/domain"
import { storeToRefs } from "pinia"
import { computed, inject, ref, toRaw, watch, type Component } from "vue"
import { RouterLink } from "vue-router"

const props = defineProps<{
  tool: BotChatToolCall
  /**
   * Identity of the agent message that owns this tool segment. Needed
   * by `respondToInterrupt` to locate the segment in `messages.value`
   * before mutating it. Not used for non-interrupt tools.
   */
  messageId: string
  /**
   * For connection tools (Drive, Gmail, Calendar, GitHub): the member whose
   * connected account this call used. Shown beside the tool name.
   */
  accountName?: string | null
}>()

const usedAccountName = computed(() =>
  CONNECTION_TOOL_NAMES.includes(props.tool.name) ? props.accountName : null
)

const botChat = inject(BotChatContextKey)
const { t, locale } = useI18n()

// Resolve the wire name (`tool.name`) to the human-friendly display name
// admins see in Settings → Custom Tools, applied uniformly to built-in
// and custom tools:
//   1. Built-in tool → its catalog label (the slash-menu display name).
//   2. Custom tool   → the admin-authored `displayName`, falling back to
//      the wire name when blank (mirrors the editor's `displayName || name`).
//   3. Unrecognized (e.g. `transferToAgent`, or a custom tool since
//      hard-deleted) → the raw wire name.
// Reads the FULL `tools` list (not `selectableTools`) so a card rendered
// from history still resolves a label after its tool was disabled/archived.
const customToolsStore = useTeamCustomToolsStore()
const { tools: customTools } = storeToRefs(customToolsStore)

const teamAgentsStore = useTeamAgentsStore()
const { allAgents } = storeToRefs(teamAgentsStore)

// Sub-agent delegation (`agents()` middleware, functions/src/bot.ts): the
// agent this `ask_<id>` call went to. `seed` is null for the default
// assistant, which has no avatar.
const delegation = computed<{ name: string; seed: string | null } | null>(
  () => {
    if (props.tool.name === delegateToolName(""))
      return { name: t("ai.toolCall.defaultAgent"), seed: null }
    const agent = allAgents.value.find(
      (a) => delegateToolName(a.id) === props.tool.name
    )
    if (!agent) return null
    return {
      name: agent.name,
      seed: agent.avatarSeed.trim() || agent.name.trim() || agent.id,
    }
  }
)

// Remote MCP tool (`mcp__<server wire-name>__<tool>`, functions/src/mcpTools.ts):
// the server's display name comes from its custom-tool integration.
// Calls to outside systems (MCP tools and webhook tools) share one confirm card.
const mcpCall = computed<{ server: string; tool: string } | null>(() => {
  const match = /^mcp__([a-z][a-zA-Z0-9_]*?)__(.+)$/.exec(props.tool.name)
  if (match) {
    const [, wire, tool] = match
    const server = customTools.value.find((entry) => entry.name === wire)
    return { server: server?.displayName || server?.name || wire, tool }
  }
  const webhook = customTools.value.find(
    (entry) =>
      entry.name === props.tool.name && entry.action.kind === "httpWebhook"
  )
  if (webhook?.action.kind !== "httpWebhook") return null
  let host = webhook.action.url
  try {
    host = new URL(webhook.action.url).host
  } catch {
    // Keep the raw URL.
  }
  return { server: host, tool: webhook.displayName || webhook.name }
})

const displayName = computed<string>(() => {
  const builtIn = botToolLabel(props.tool.name)
  if (builtIn) return builtIn
  if (mcpCall.value) return `${mcpCall.value.tool} · ${mcpCall.value.server}`
  if (delegation.value) {
    const name = delegation.value.name
    return props.tool.output === undefined
      ? t("ai.toolCall.askingAgent", { name })
      : t("ai.toolCall.askAgent", { name })
  }
  const custom = customTools.value.find(
    (entry) => entry.name === props.tool.name
  )
  if (custom) return custom.displayName || custom.name
  return props.tool.name
})

const isInterrupt = computed(
  () => props.tool.isInterrupt === true && props.tool.output === undefined
)
// A tool without output is only RUNNING while its own turn still streams:
// this viewer is sending and the tool's message is the last one. Anything
// else came from a committed snapshot, so the turn stopped or failed before
// the tool returned. That's STOPPED, not a spinner that never ends.
const isTurnInFlight = computed(
  () =>
    !botChat ||
    (botChat.isSending.value &&
      botChat.messages.value.at(-1)?.id === props.messageId)
)
const isRunning = computed(
  () =>
    !isInterrupt.value &&
    props.tool.output === undefined &&
    isTurnInFlight.value
)
const isStopped = computed(
  () =>
    !isInterrupt.value &&
    props.tool.output === undefined &&
    !isTurnInFlight.value
)
const isDone = computed(
  () => !isInterrupt.value && props.tool.output !== undefined
)

// A pending interrupt (`isInterrupt`) means an unanswered askQuestion — but
// that splits in two by POSITION in the conversation:
//   • Live — it's the last segment of the last message, so the chat is
//     genuinely paused on it and the interactive choice form is the point.
//   • Abandoned — the user didn't answer and sent another message instead,
//     so content now follows it. Resuming a superseded interrupt would fail,
//     so we render it read-only as a collapsed historical card.
// An interrupt PAUSES the turn, so a live one can never have anything after
// it; being the conversation tail is exactly what separates the two. We
// compare the reactive tool by reference — `AiChat` passes the segment's
// `tool` through untouched (no clone), so identity holds.
const isConversationTail = computed(() => {
  const msgs = botChat?.messages.value
  if (!msgs || msgs.length === 0) return false
  const segments = msgs[msgs.length - 1].segments
  if (!segments || segments.length === 0) return false
  const lastSegment = segments[segments.length - 1]
  return lastSegment.kind === "tool" && lastSegment.tool === props.tool
})
const isLiveInterrupt = computed(
  () => isInterrupt.value && isConversationTail.value
)
const isAbandonedInterrupt = computed(
  () => isInterrupt.value && !isConversationTail.value
)

// Only live interrupts need attention. Ordinary running tools and historical
// cards start collapsed; the trigger still lets the user inspect them.
const open = ref(isLiveInterrupt.value)
watch([isLiveInterrupt, isRunning], ([liveInterrupt]) => {
  // Close on completion or supersession, and reopen if a failed response
  // restores the interrupt. Watch both states so running -> interrupt opens.
  open.value = liveInterrupt
})

// ── askQuestion-specific input shape ───────────────────────────────────────
//
// `tool.input` is `unknown` at the type level (the server sends raw
// model output through). For our `askQuestion` interrupt the runtime
// shape is `{ question, choices, allowOther? }`. We narrow defensively
// so a malformed payload (model hallucination on the input schema)
// degrades gracefully instead of crashing the renderer.
interface AskQuestionInput {
  question: string
  choices: string[]
  allowOther?: boolean
}

const askQuestionInput = computed<AskQuestionInput | null>(() => {
  if (props.tool.name !== "askQuestion") return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const question = typeof obj.question === "string" ? obj.question : ""
  const choices = Array.isArray(obj.choices)
    ? (obj.choices as unknown[]).filter(
        (c): c is string => typeof c === "string"
      )
    : []
  if (!question || choices.length === 0) return null
  return {
    question,
    choices,
    allowOther: obj.allowOther === true,
  }
})

// A resolved askQuestion — the user answered and the tool produced output.
// Detected by tool NAME + presence of `output`, NOT by `isInterrupt`: the
// server's history denormalizer (and our own stream reducer, when a
// `toolResult` lands) DELETE the
// flag the instant an answer lands, so a persisted/reloaded answered
// question never carries it. Keying the check on `isInterrupt === true`
// left this branch permanently dead and dropped every answered question
// into the generic fallback. `isInterrupt` stays meaningful only for the
// PENDING state, which `isInterrupt` / `isRunning` above still use.
const isResolvedInterrupt = computed(
  () => props.tool.name === "askQuestion" && props.tool.output !== undefined
)

// Just the question string from the askQuestion input. The resolved view
// (unlike the pending form) doesn't render choices, so we read `question`
// directly rather than through `askQuestionInput` — that keeps an answered
// Q&A rendering even when the choices are missing or malformed.
const questionText = computed<string>(() => {
  if (props.tool.name !== "askQuestion") return ""
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return ""
  const question = (raw as Record<string, unknown>).question
  return typeof question === "string" ? question : ""
})

// Narrow `tool.output` to the `{ answer: string }` shape produced by
// `respondToInterrupt`. Anything else returns null and we fall through
// to the generic fallback view.
const interruptAnswer = computed<string | null>(() => {
  if (!isResolvedInterrupt.value) return null
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  return typeof obj.answer === "string" ? obj.answer : null
})

const isSubmitting = ref(false)

const submitAnswer = async (answer: string) => {
  if (!botChat) return
  if (!answer) return
  if (isSubmitting.value) return
  isSubmitting.value = true
  try {
    await botChat.respondToInterrupt({
      messageId: props.messageId,
      ref: props.tool.ref,
      name: props.tool.name,
      answer: { answer },
    })
  } finally {
    isSubmitting.value = false
  }
}

// The live form is the shadcn Questionnaire: ONE required item whose `name`
// is "answer", so the form's FormData is exactly the `{ answer: string }`
// payload `respondToInterrupt` submits for server-side validation. Declaring
// `choices` on the item definition pins the letter shortcuts to the declared
// order (per-DOM fallback assignment would reshuffle if choices re-render).
const askQuestionItems = computed<QuestionnaireItemDefinition[]>(() => {
  const input = askQuestionInput.value
  if (!input) return []
  return [
    {
      name: "answer",
      required: true,
      choices: input.choices.map((choice) => ({ value: choice })),
    },
  ]
})

const onQuestionnaireSubmit = (event: Event) => {
  // Without this the native form submit navigates the SPA away.
  event.preventDefault()
  const answer = String(
    new FormData(event.target as HTMLFormElement).get("answer") ?? ""
  ).trim()
  if (!answer) return
  void submitAnswer(answer)
}

// ── Calendar-write confirmation (connection tools, P2) ─────────────────────
//
// `createCalendarEvent` / `updateCalendarEvent` pause on a confirm interrupt.
// The card renders straight from `tool.input` — the server validates the same
// input STRICTLY and executes a deterministic payload from it, so what the
// card shows is exactly what an Approve writes (the stream whitelists tool
// fields to ref/name/input/isInterrupt, so input is the only channel anyway).
// Names come from the shared vocabulary, so the server dispatch and this
// card can't drift.
const CALENDAR_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set(
  GOOGLE_CALENDAR_WRITE_TOOL_NAMES
)
const isCalendarWrite = computed(() =>
  CALENDAR_WRITE_TOOL_NAMES.has(props.tool.name)
)

interface CalendarWriteDraft {
  action: "create" | "update"
  eventId: string | null
  summary: string | null
  start: string | null
  end: string | null
  allDay: boolean
  location: string | null
  description: string | null
  attendees: string[]
}

const draftString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null

const calendarWriteDraft = computed<CalendarWriteDraft | null>(() => {
  if (!isCalendarWrite.value) return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  return {
    action: props.tool.name === "createCalendarEvent" ? "create" : "update",
    eventId: draftString(obj.eventId),
    summary: draftString(obj.summary),
    start: draftString(obj.start),
    end: draftString(obj.end),
    allDay: obj.allDay === true,
    location: draftString(obj.location),
    description: draftString(obj.description),
    attendees: Array.isArray(obj.attendees)
      ? (obj.attendees as unknown[]).filter(
          (entry): entry is string => typeof entry === "string"
        )
      : [],
  }
})

/** Human-readable draft time; all-day dates pass through as-is. */
const formatDraftTime = (iso: string | null, allDay: boolean): string => {
  if (!iso) return ""
  if (allDay) return iso
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

const draftTimeRange = computed<string>(() => {
  const draft = calendarWriteDraft.value
  if (!draft || !draft.start) return ""
  const start = formatDraftTime(draft.start, draft.allDay)
  const end = draft.end ? formatDraftTime(draft.end, draft.allDay) : ""
  return end && end !== start ? `${start} – ${end}` : start
})

const submittingDecision = ref<"approve" | "cancel" | null>(null)

const submitDecision = async (approved: boolean) => {
  if (!botChat || submittingDecision.value) return
  submittingDecision.value = approved ? "approve" : "cancel"
  try {
    await botChat.respondToInterrupt({
      messageId: props.messageId,
      ref: props.tool.ref,
      name: props.tool.name,
      answer: { approved },
    })
  } finally {
    submittingDecision.value = null
  }
}

// ── Drive-write confirmation (connection tools, D2) ─────────────────────────
//
// `createDriveFile` / `updateDriveFile` follow the calendar P2 pattern
// exactly: the card renders the strict-validated draft from `tool.input`,
// approval restarts the tool server-side, and the outcome card keys off the
// `written | declined | failed` discriminator. Names come from the shared
// vocabulary, so the server dispatch and this card can't drift.
const DRIVE_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set(
  GOOGLE_DRIVE_WRITE_TOOL_NAMES
)
const isDriveWrite = computed(() => DRIVE_WRITE_TOOL_NAMES.has(props.tool.name))

interface DriveWriteDraft {
  action: "create" | "update"
  name: string | null
  /** Effective kind — mirrors the server-side default of "document". */
  kind: "document" | "text"
  folderId: string | null
  fileId: string | null
  contentPreview: string
  contentChars: number
}

const DRIVE_PREVIEW_CHARS = 280

const driveWriteDraft = computed<DriveWriteDraft | null>(() => {
  if (!isDriveWrite.value) return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const content = typeof obj.content === "string" ? obj.content : ""
  return {
    action: props.tool.name === "createDriveFile" ? "create" : "update",
    name: draftString(obj.name),
    kind: obj.kind === "text" ? "text" : "document",
    folderId: draftString(obj.folderId),
    fileId: draftString(obj.fileId),
    contentPreview:
      content.length > DRIVE_PREVIEW_CHARS
        ? `${content.slice(0, DRIVE_PREVIEW_CHARS)}…`
        : content,
    contentChars: content.length,
  }
})

// ── GitHub-write confirmation (connection tools, P2) ────────────────────────
//
// createGitHubIssue / addGitHubComment / updateGitHubIssue follow the
// calendar/drive pattern: the card renders the strict-validated draft from
// `tool.input`, approval restarts the tool server-side, and the outcome card
// keys off the `written | declined | failed` discriminator. Names come from
// the shared vocabulary so the server dispatch and this card can't drift.
const GITHUB_WRITE_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  GITHUB_WRITE_TOOL_NAMES
)
const isGitHubWrite = computed(() =>
  GITHUB_WRITE_TOOL_NAME_SET.has(props.tool.name)
)

interface GitHubWriteDraft {
  action: "create" | "comment" | "update"
  repo: string | null
  title: string | null
  issueNumber: number | null
  bodyPreview: string
  state: string | null
  labels: string[]
}

const GITHUB_PREVIEW_CHARS = 280

const gitHubWriteDraft = computed<GitHubWriteDraft | null>(() => {
  if (!isGitHubWrite.value) return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const action =
    props.tool.name === "createGitHubIssue"
      ? "create"
      : props.tool.name === "addGitHubComment"
        ? "comment"
        : "update"
  const body = typeof obj.body === "string" ? obj.body : ""
  return {
    action,
    repo: draftString(obj.repo),
    title: draftString(obj.title),
    issueNumber: typeof obj.issueNumber === "number" ? obj.issueNumber : null,
    bodyPreview:
      body.length > GITHUB_PREVIEW_CHARS
        ? `${body.slice(0, GITHUB_PREVIEW_CHARS)}…`
        : body,
    state: draftString(obj.state),
    labels: Array.isArray(obj.labels)
      ? (obj.labels as unknown[]).filter(
          (entry): entry is string => typeof entry === "string"
        )
      : [],
  }
})

const gitHubWriteTitleKey = computed<string>(() => {
  const action = gitHubWriteDraft.value?.action
  return action === "create"
    ? "ai.toolCall.gitHubWrite.createTitle"
    : action === "comment"
      ? "ai.toolCall.gitHubWrite.commentTitle"
      : "ai.toolCall.gitHubWrite.updateTitle"
})

// ── Gmail-send confirmation (connection tools) ──────────────────────────────
//
// `sendGmailMessage` follows the calendar/drive/GitHub pattern: the card
// renders the strict-validated draft from `tool.input`, approval restarts
// the tool server-side, and the outcome card keys off the
// `written | declined | failed` discriminator. Names come from the shared
// vocabulary so the server dispatch and this card can't drift.
const GMAIL_WRITE_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  GOOGLE_GMAIL_WRITE_TOOL_NAMES
)
const isGmailWrite = computed(() =>
  GMAIL_WRITE_TOOL_NAME_SET.has(props.tool.name)
)

interface GmailSendDraftView {
  to: string[]
  cc: string[]
  subject: string | null
  /** Non-null = a threaded reply; the subject derives "Re: …" server-side. */
  replyToMessageId: string | null
  bodyPreview: string
  bodyChars: number
}

const GMAIL_PREVIEW_CHARS = 280

const gmailSendDraft = computed<GmailSendDraftView | null>(() => {
  if (!isGmailWrite.value) return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const body = typeof obj.body === "string" ? obj.body : ""
  const recipients = (value: unknown): string[] =>
    Array.isArray(value)
      ? (value as unknown[]).filter(
          (entry): entry is string => typeof entry === "string"
        )
      : []
  return {
    to: recipients(obj.to),
    cc: recipients(obj.cc),
    subject: draftString(obj.subject),
    replyToMessageId: draftString(obj.replyToMessageId),
    bodyPreview:
      body.length > GMAIL_PREVIEW_CHARS
        ? `${body.slice(0, GMAIL_PREVIEW_CHARS)}…`
        : body,
    bodyChars: body.length,
  }
})

// ── Connection-write confirmation view (one shape for all four) ────────────
//
// The four write families share ONE contract: a live interrupt asks for
// Approve / Cancel, an abandoned one is read-only, and a finished one
// renders its REAL tool output `{ ok, outcome, <payload> }`. The server's
// `message` is MODEL-directed prose ("Ask them to reconnect…") — never shown
// verbatim; copy comes from i18n keyed off `outcome`. Between the optimistic
// flip (output = `{ approved }`) and the streamed toolResult, an interim
// "deciding" state keeps the card honest about what's still in flight.
//
// `failed` vs `declined` is load-bearing: a deliberate Cancel is `ok: false`
// but NOT an error, so it must not wear the destructive treatment.
type WriteNamespace =
  "calendarWrite" | "driveWrite" | "gitHubWrite" | "gmailSend" | "mcpCall"

interface WriteResult {
  kind: "written" | "declined" | "failed" | "deciding"
  link: string | null
}

const parseWriteResult = (
  output: unknown,
  payloadKey: string,
  linkKey: string
): WriteResult | null => {
  if (!output || typeof output !== "object") return null
  const obj = output as Record<string, unknown>
  if (typeof obj.ok === "boolean") {
    const outcome = obj.outcome
    if (outcome !== "written" && outcome !== "declined" && outcome !== "failed")
      return null
    const payload = obj[payloadKey]
    const link =
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>)[linkKey]
        : null
    return { kind: outcome, link: typeof link === "string" ? link : null }
  }
  if (typeof obj.approved === "boolean") return { kind: "deciding", link: null }
  return null
}

interface WriteDetail {
  text: string
  tone: "lead" | "plain" | "muted" | "quote" | "meta"
}

interface WriteConfirmView {
  ns: WriteNamespace
  title: string
  /** Short identifier for the read-only cards (event, file, repo, recipients). */
  subject: string | null
  details: WriteDetail[]
  openLabel: string
  result: WriteResult | null
}

const detail = (
  text: string | null | undefined,
  tone: WriteDetail["tone"]
): WriteDetail[] => (text ? [{ text, tone }] : [])

const writeConfirm = computed<WriteConfirmView | null>(() => {
  const output = props.tool.output
  const result = (payloadKey: string, linkKey = "link") =>
    output === undefined ? null : parseWriteResult(output, payloadKey, linkKey)

  if (isCalendarWrite.value) {
    const d = calendarWriteDraft.value
    return {
      ns: "calendarWrite",
      title: t(
        d?.action === "update"
          ? "ai.toolCall.calendarWrite.updateTitle"
          : "ai.toolCall.calendarWrite.createTitle"
      ),
      subject: d?.summary ?? null,
      details: d
        ? [
            ...detail(d.summary, "lead"),
            ...detail(draftTimeRange.value, "muted"),
            ...detail(d.location, "muted"),
            ...detail(d.description, "muted"),
            ...detail(
              d.attendees.length > 0
                ? `${t("ai.toolCall.calendarWrite.attendees", d.attendees.length)}: ${d.attendees.join(", ")}`
                : null,
              "muted"
            ),
            ...detail(
              d.eventId
                ? `${t("ai.toolCall.calendarWrite.eventId")}: ${d.eventId}`
                : null,
              "meta"
            ),
          ]
        : [],
      openLabel: t("ai.toolCall.calendarWrite.openEvent"),
      result: result("event"),
    }
  }

  if (isDriveWrite.value) {
    const d = driveWriteDraft.value
    const kind = d
      ? t(
          d.kind === "document"
            ? "ai.toolCall.driveWrite.kindDocument"
            : "ai.toolCall.driveWrite.kindText"
        )
      : ""
    return {
      ns: "driveWrite",
      title: t(
        d?.action === "update"
          ? "ai.toolCall.driveWrite.updateTitle"
          : "ai.toolCall.driveWrite.createTitle"
      ),
      subject: d?.name ?? null,
      details: d
        ? [
            ...detail(d.name, "lead"),
            ...detail(
              d.contentChars > 0
                ? `${kind} · ${t("ai.toolCall.driveWrite.contentChars", d.contentChars)}`
                : kind,
              "muted"
            ),
            ...detail(d.contentPreview, "quote"),
            ...detail(
              d.folderId
                ? `${t("ai.toolCall.driveWrite.folder")}: ${d.folderId}`
                : null,
              "meta"
            ),
            ...detail(
              d.fileId
                ? `${t("ai.toolCall.driveWrite.file")}: ${d.fileId}`
                : null,
              "meta"
            ),
          ]
        : [],
      openLabel: t("ai.toolCall.driveWrite.openFile"),
      result: result("file"),
    }
  }

  if (isGitHubWrite.value) {
    const d = gitHubWriteDraft.value
    const repo = d?.repo
      ? `${d.repo}${d.issueNumber ? `#${d.issueNumber}` : ""}`
      : null
    return {
      ns: "gitHubWrite",
      title: t(gitHubWriteTitleKey.value),
      subject: repo,
      details: d
        ? [
            ...detail(repo, "lead"),
            ...detail(d.title, "plain"),
            ...detail(d.bodyPreview, "quote"),
            ...detail(
              d.state
                ? `${t("ai.toolCall.gitHubWrite.state")}: ${d.state}`
                : null,
              "meta"
            ),
            ...detail(
              d.labels.length > 0
                ? `${t("ai.toolCall.gitHubWrite.labels")}: ${d.labels.join(", ")}`
                : null,
              "meta"
            ),
          ]
        : [],
      openLabel: t("ai.toolCall.gitHubWrite.openItem"),
      result: result("item", "url"),
    }
  }

  if (isGmailWrite.value) {
    const d = gmailSendDraft.value
    const to = d && d.to.length > 0 ? d.to.join(", ") : null
    return {
      ns: "gmailSend",
      title: t(
        d?.replyToMessageId
          ? "ai.toolCall.gmailSend.replyTitle"
          : "ai.toolCall.gmailSend.sendTitle"
      ),
      subject: to,
      details: d
        ? [
            ...detail(
              to ? `${t("ai.toolCall.gmailSend.to")}: ${to}` : null,
              "lead"
            ),
            ...detail(
              d.cc.length > 0
                ? `${t("ai.toolCall.gmailSend.cc")}: ${d.cc.join(", ")}`
                : null,
              "muted"
            ),
            // A reply without an explicit subject derives "Re: <original>"
            // server-side — say so rather than showing an empty line.
            ...detail(
              d.subject ?? t("ai.toolCall.gmailSend.derivedSubject"),
              "plain"
            ),
            ...detail(d.bodyPreview, "quote"),
            ...detail(
              t("ai.toolCall.gmailSend.bodyChars", d.bodyChars),
              "meta"
            ),
          ]
        : [],
      openLabel: t("ai.toolCall.gmailSend.openItem"),
      result: result("email"),
    }
  }

  if (mcpCall.value) {
    const input =
      props.tool.input && typeof props.tool.input === "object"
        ? (props.tool.input as Record<string, unknown>)
        : {}
    return {
      ns: "mcpCall",
      title: t("ai.toolCall.mcpCall.title", { tool: mcpCall.value.tool }),
      subject: mcpCall.value.server,
      details: [
        ...detail(mcpCall.value.server, "lead"),
        ...Object.entries(input)
          .slice(0, 8)
          .flatMap(([key, value]) =>
            detail(
              `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`.slice(
                0,
                300
              ),
              "plain"
            )
          ),
      ],
      openLabel: "",
      result: output === undefined ? null : parseMcpResult(output),
    }
  }

  return null
})

/**
 * MCP results are whatever the remote server returned, so only the decision
 * states get the confirm card's outcome; a real result (and a non-declined
 * failure's text) falls through to the generic output renderer.
 */
function parseMcpResult(output: unknown): WriteResult | null {
  if (!output || typeof output !== "object") return null
  const obj = output as Record<string, unknown>
  // The confirm stamp, by its exact keys: a real result may carry `approved`.
  const keys = Object.keys(obj).sort().join()
  if (keys === "approved,decidedAt,decidedByUid")
    return { kind: "deciding", link: null }
  if (obj.ok === false && obj.status === "declined")
    return { kind: "declined", link: null }
  return null
}

const WRITE_DETAIL_TONES: Record<WriteDetail["tone"], string> = {
  lead: "text-foreground font-medium",
  plain: "text-foreground",
  muted: "text-muted-foreground",
  quote: "text-muted-foreground border-l-2 pl-2 text-xs whitespace-pre-wrap",
  meta: "text-muted-foreground/80 text-xs",
}

// ── Per-tool typed accessors ──────────────────────────────────────────────
//
// Each accessor narrows `tool.input` / `tool.output` against the
// server-side schema for that tool. Returns `null` on shape mismatch
// so the template falls through to the JSON fallback view instead of
// rendering a half-broken card. None of these need to be perfectly
// strict — they just need to recognize a well-formed payload.

// rollDice — input: {} (empty), output: number 1..6
const diceOutput = computed<number | null>(() => {
  if (props.tool.name !== "rollDice") return null
  const raw = props.tool.output
  if (typeof raw !== "number") return null
  if (!Number.isInteger(raw) || raw < 1 || raw > 6) return null
  return raw
})

// searchWorkspaceNodes — input: { query, limit, scope }, output: { results, truncated }
interface SearchInput {
  query: string
  limit?: number
  scope?: "code" | "write" | "both"
}
interface SearchResult {
  nodeId: string
  scope: "code" | "write"
  name: string
  type: "folder" | "file"
  snippet: string
  distance?: number
}
interface SearchOutput {
  results: SearchResult[]
  truncated: boolean
}

const searchInput = computed<SearchInput | null>(() => {
  if (props.tool.name !== "searchWorkspaceNodes") return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const query = typeof obj.query === "string" ? obj.query : ""
  if (!query) return null
  const limit = typeof obj.limit === "number" ? obj.limit : undefined
  const scope =
    obj.scope === "code" || obj.scope === "write" || obj.scope === "both"
      ? obj.scope
      : undefined
  return { query, limit, scope }
})

const searchOutput = computed<SearchOutput | null>(() => {
  if (props.tool.name !== "searchWorkspaceNodes") return null
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.results)) return null
  const results: SearchResult[] = []
  for (const entry of obj.results as unknown[]) {
    if (!entry || typeof entry !== "object") continue
    const e = entry as Record<string, unknown>
    const nodeId = typeof e.nodeId === "string" ? e.nodeId : ""
    const scope = e.scope === "code" || e.scope === "write" ? e.scope : null
    const name = typeof e.name === "string" ? e.name : ""
    const type = e.type === "folder" || e.type === "file" ? e.type : "file"
    const snippet = typeof e.snippet === "string" ? e.snippet : ""
    const distance = typeof e.distance === "number" ? e.distance : undefined
    if (!nodeId || !scope || !name) continue
    results.push({ nodeId, scope, name, type, snippet, distance })
  }
  const truncated = obj.truncated === true
  return { results, truncated }
})

// summarizeNode — output: { summary, keyPoints[], suggestedTags[], model, error? }
//
// We don't surface the input (scope + nodeId) in the rendered card —
// a raw nodeId isn't human-friendly, and the user typically already
// knows which node they asked about. The tool's structured output is
// self-contained.
interface SummarizeOutput {
  summary: string
  keyPoints: string[]
  suggestedTags: string[]
  model: string
  error?: string
}

const summarizeOutput = computed<SummarizeOutput | null>(() => {
  if (props.tool.name !== "summarizeNode") return null
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const summary = typeof obj.summary === "string" ? obj.summary : ""
  const keyPoints = Array.isArray(obj.keyPoints)
    ? (obj.keyPoints as unknown[]).filter(
        (p): p is string => typeof p === "string"
      )
    : []
  const suggestedTags = Array.isArray(obj.suggestedTags)
    ? (obj.suggestedTags as unknown[]).filter(
        (p): p is string => typeof p === "string"
      )
    : []
  const model = typeof obj.model === "string" ? obj.model : ""
  const error =
    typeof obj.error === "string" && obj.error ? obj.error : undefined
  // Recognize the error variant (returned by the tool when summarize
  // couldn't run) — otherwise require at least a non-empty summary
  // before treating the payload as a successful structured result.
  if (error) return { summary: "", keyPoints, suggestedTags, model, error }
  if (!summary) return null
  return { summary, keyPoints, suggestedTags, model }
})

// compareNodes — input: { refs[], focus? }, output: { overview, agreements[],
// disagreements[], perNode[], model, error? }
//
// Mirrors `summarizeNode`'s structured-output card shape, but for N
// documents. The `perNode` list lets users see what each input
// contributed without re-reading the bodies.
interface CompareInput {
  refs: { scope: "code" | "write"; nodeId: string }[]
  focus?: string
}
interface ComparePerNode {
  scope: "code" | "write"
  nodeId: string
  name: string
  contribution: string
}
interface CompareOutput {
  overview: string
  agreements: string[]
  disagreements: string[]
  perNode: ComparePerNode[]
  model: string
  error?: string
}

const compareInput = computed<CompareInput | null>(() => {
  if (props.tool.name !== "compareNodes") return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.refs)) return null
  const refs: CompareInput["refs"] = []
  for (const entry of obj.refs as unknown[]) {
    if (!entry || typeof entry !== "object") continue
    const e = entry as Record<string, unknown>
    const scope = e.scope === "code" || e.scope === "write" ? e.scope : null
    const nodeId = typeof e.nodeId === "string" ? e.nodeId : ""
    if (!scope || !nodeId) continue
    refs.push({ scope, nodeId })
  }
  if (refs.length === 0) return null
  const focus =
    typeof obj.focus === "string" && obj.focus.trim() ? obj.focus : undefined
  return { refs, focus }
})

const compareOutput = computed<CompareOutput | null>(() => {
  if (props.tool.name !== "compareNodes") return null
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const error =
    typeof obj.error === "string" && obj.error ? obj.error : undefined
  const overview = typeof obj.overview === "string" ? obj.overview : ""
  const agreements = Array.isArray(obj.agreements)
    ? (obj.agreements as unknown[]).filter(
        (p): p is string => typeof p === "string"
      )
    : []
  const disagreements = Array.isArray(obj.disagreements)
    ? (obj.disagreements as unknown[]).filter(
        (p): p is string => typeof p === "string"
      )
    : []
  const perNode: ComparePerNode[] = []
  if (Array.isArray(obj.perNode)) {
    for (const entry of obj.perNode as unknown[]) {
      if (!entry || typeof entry !== "object") continue
      const e = entry as Record<string, unknown>
      const scope = e.scope === "code" || e.scope === "write" ? e.scope : null
      const nodeId = typeof e.nodeId === "string" ? e.nodeId : ""
      const name = typeof e.name === "string" ? e.name : ""
      const contribution =
        typeof e.contribution === "string" ? e.contribution : ""
      if (!scope || !nodeId || !name) continue
      perNode.push({ scope, nodeId, name, contribution })
    }
  }
  const model = typeof obj.model === "string" ? obj.model : ""
  if (error) {
    return {
      overview: "",
      agreements: [],
      disagreements: [],
      perNode: [],
      model,
      error,
    }
  }
  // Recognize the success shape: overview must be present OR per-node
  // entries must exist. A model that returned `error: undefined` with
  // an empty body has nothing useful — fall through to the JSON dump.
  if (!overview && perNode.length === 0) return null
  return { overview, agreements, disagreements, perNode, model }
})

// findRelatedNodes — input: { scope, nodeId, searchScope?, limit? },
// output: { results[], truncated } — same result shape as
// searchWorkspaceNodes (so the card list reuses the same row layout).
interface RelatedInput {
  scope: "code" | "write"
  nodeId: string
}
interface RelatedOutput {
  results: SearchResult[]
  truncated: boolean
}

const relatedInput = computed<RelatedInput | null>(() => {
  if (props.tool.name !== "findRelatedNodes") return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const scope = obj.scope === "code" || obj.scope === "write" ? obj.scope : null
  const nodeId = typeof obj.nodeId === "string" ? obj.nodeId : ""
  if (!scope || !nodeId) return null
  return { scope, nodeId }
})

const relatedOutput = computed<RelatedOutput | null>(() => {
  if (props.tool.name !== "findRelatedNodes") return null
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.results)) return null
  const results: SearchResult[] = []
  for (const entry of obj.results as unknown[]) {
    if (!entry || typeof entry !== "object") continue
    const e = entry as Record<string, unknown>
    const nodeId = typeof e.nodeId === "string" ? e.nodeId : ""
    const scope = e.scope === "code" || e.scope === "write" ? e.scope : null
    const name = typeof e.name === "string" ? e.name : ""
    const type = e.type === "folder" || e.type === "file" ? e.type : "file"
    const snippet = typeof e.snippet === "string" ? e.snippet : ""
    const distance = typeof e.distance === "number" ? e.distance : undefined
    if (!nodeId || !scope || !name) continue
    results.push({ nodeId, scope, name, type, snippet, distance })
  }
  return { results, truncated: obj.truncated === true }
})

// browseInternet — input: { query }, output: { ok, answer, sources[], retrievedAt }
//
// Live web search. We render the query and the synthesized `answer` as
// markdown (the answer is model-written prose, often with lists/links) plus
// the grounding sources as external links. `ok` / `retrievedAt` aren't
// surfaced — when the search fails, `answer` is itself a plain-language
// explanation, so the markdown body already carries that story.
interface BrowseInternetSource {
  title: string
  url: string
}
interface BrowseInternetOutput {
  answer: string
  sources: BrowseInternetSource[]
}

const browseInternetInput = computed<string | null>(() => {
  if (props.tool.name !== "browseInternet") return null
  const raw = props.tool.input
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  return typeof obj.query === "string" && obj.query ? obj.query : null
})

const hostnameOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

const browseInternetOutput = computed<BrowseInternetOutput | null>(() => {
  if (props.tool.name !== "browseInternet") return null
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const answer = typeof obj.answer === "string" ? obj.answer : ""
  if (!answer) return null
  const sources: BrowseInternetSource[] = []
  if (Array.isArray(obj.sources)) {
    for (const entry of obj.sources as unknown[]) {
      if (!entry || typeof entry !== "object") continue
      const e = entry as Record<string, unknown>
      const url = typeof e.url === "string" ? e.url : ""
      if (!url) continue
      // The server falls back to the URL when a grounding chunk has no
      // title; a hostname reads better than a long redirect URL.
      const title =
        typeof e.title === "string" && e.title && e.title !== url
          ? e.title
          : hostnameOf(url)
      sources.push({ title, url })
    }
  }
  return { answer, sources }
})

// Delegation — input: { task, name? }, output: { response, status?, … }.
// Genkit runs the sub-agent inside this one call and doesn't stream its
// steps, so the card shows what was asked and what came back.
const delegationTask = computed<string | null>(() => {
  if (!delegation.value) return null
  const raw = props.tool.input as Record<string, unknown> | null | undefined
  return typeof raw?.task === "string" && raw.task.trim() ? raw.task : null
})
const delegationOutput = computed<{ response: string; failed: boolean } | null>(
  () => {
    if (!delegation.value) return null
    const raw = props.tool.output as Record<string, unknown> | null | undefined
    const response = typeof raw?.response === "string" ? raw.response : ""
    if (!response) return null
    // ponytail: store-less sub-agents report failure only as this response
    // prefix (no `status`); switch to `status` if they ever get a store.
    const failed =
      raw?.status === "failed" ||
      raw?.status === "aborted" ||
      response.startsWith("Error calling agent")
    return { response, failed }
  }
)

// ── Per-tool helpers ───────────────────────────────────────────────────────

const searchScopeLabel = (scope: "code" | "write") =>
  scope === "code"
    ? t("ai.toolCall.search.scopeCode")
    : t("ai.toolCall.search.scopeWrite")

// ── Generic fallback (tools without a dedicated view) ───────────────────
// BotToolPayload lays each payload out by shape. Empty inputs (zero-arg
// tools like rollDice) are noise, so the input section hides for them.
// On failure the fallback leads with the error in words (the common
// `error` / `message` / `reason` string on the output) and tucks the raw
// payload under a collapsed "Details" row.
const fallbackError = computed<string | null>(() => {
  if (!isErrorResult.value) return null
  const out = props.tool.output
  if (typeof out === "string") return out
  if (!out || typeof out !== "object") return null
  const obj = out as Record<string, unknown>
  for (const key of ["error", "message", "reason"]) {
    const value = obj[key]
    if (typeof value === "string" && value.trim()) return value
    // `{ error: { message } }` (HTTP-style error bodies)
    if (value && typeof value === "object") {
      const nested = (value as Record<string, unknown>).message
      if (typeof nested === "string" && nested.trim()) return nested
    }
  }
  return t("ai.toolCall.failedNote")
})

const hasInput = computed(() => {
  const input = props.tool.input
  if (input === undefined || input === null) return false
  return !(
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === 0
  )
})

// ── Humanized fallback section labels ──────────────────────────────────────
//
// The generic fallback labels its two sections by what they MEAN to the
// reader, not by the wire roles "Input"/"Output": an askQuestion shows a
// "Question" and an "Answer"; a search shows a "Search" and "Results".
// Tools with a dedicated renderer only reach the fallback on a malformed
// payload, but friendly labels keep even that degraded view readable.
// Custom and unrecognized tools (anything not in the map) fall back to a
// general "Request" / "Response". Keyed by `string` rather than a tool
// union because the fallback handles names that arrive straight off the
// wire (custom tools, `transferToAgent`, future server tools).
const FALLBACK_LABEL_KEYS: Record<string, { input: string; output: string }> = {
  askQuestion: {
    input: "ai.toolCall.labels.question",
    output: "ai.toolCall.labels.answer",
  },
  rollDice: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.result",
  },
  searchWorkspaceNodes: {
    input: "ai.toolCall.labels.search",
    output: "ai.toolCall.labels.results",
  },
  summarizeNode: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.summary",
  },
  browseInternet: {
    input: "ai.toolCall.labels.search",
    output: "ai.toolCall.labels.answer",
  },
  compareNodes: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.comparison",
  },
  findRelatedNodes: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.related",
  },
  saveMemory: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.result",
  },
  recallMemory: {
    input: "ai.toolCall.labels.search",
    output: "ai.toolCall.labels.results",
  },
  createCalendarEvent: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.result",
  },
  updateCalendarEvent: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.result",
  },
  createDriveFile: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.result",
  },
  updateDriveFile: {
    input: "ai.toolCall.labels.request",
    output: "ai.toolCall.labels.result",
  },
}

const inputLabel = computed(() =>
  t(FALLBACK_LABEL_KEYS[props.tool.name]?.input ?? "ai.toolCall.labels.request")
)
const outputLabel = computed(() =>
  t(
    FALLBACK_LABEL_KEYS[props.tool.name]?.output ??
      "ai.toolCall.labels.response"
  )
)

/**
 * Whether the current `tool.name` has a dedicated done-state renderer
 * AND that renderer's narrower successfully parsed the payload. When
 * false we fall back to the generic JSON view — either because the
 * tool is new (server-side schema we haven't styled yet) or because
 * the model returned a malformed payload our narrower rejected.
 */
const hasCustomDoneRenderer = computed(() => {
  if (!isDone.value) return false
  if (delegation.value) return delegationOutput.value !== null
  switch (props.tool.name) {
    case "rollDice":
      return diceOutput.value !== null
    case "searchWorkspaceNodes":
      return searchOutput.value !== null
    case "summarizeNode":
      return summarizeOutput.value !== null
    case "compareNodes":
      return compareOutput.value !== null
    case "findRelatedNodes":
      return relatedOutput.value !== null
    case "browseInternet":
      return browseInternetOutput.value !== null
    case GENUI_TOOL_NAME:
      return genuiRejection.value !== null
    case "googleCalendar":
    case "googleDrive":
    case "readDriveFile":
    case "gitHub":
    case "readGitHubFile":
    case "googleGmail":
    case "readGmailMessage":
      return appResult.value !== null
    case "readNode":
    case "createNode":
    case "updateNodeContent":
    case "renameNode":
    case "moveNode":
    case "archiveNode":
    case "unarchiveNode":
      return nodeResult.value !== null
    // Connection writes render their own outcome card — including the
    // user-declined case, which is `ok: false` but NOT an error (so this
    // also keeps `isErrorResult` from painting a deliberate Cancel as
    // "Failed").
    default:
      return (writeConfirm.value?.result ?? null) !== null
  }
})

// ── Workspace node tools ────────────────────────────────────────────────────
//
// readNode and the node writes share one result row: the doc (icon + name),
// what happened to it, and the whole row links to it. All share the output
// `{ ok, nodeId?, name?, message }` (readNode adds `type` + `content`). The
// name comes from the output, then the input, then the file tree's in-memory
// cache — no extra reads, so an uncached name falls back to "Untitled".
const fileTreeStore = useFileTreeStore()
const { currentTeamId, currentWorkspaceId } = storeToRefs(useAuthStore())
const asText = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined

interface NodeResult {
  name: string
  type: "file" | "folder"
  detail: string
  failed: boolean
  to: string | null
  /** updateNodeContent only, when the doc's earlier text is in this chat. */
  diff?: { hunks: (DiffLine | null)[]; added: number; removed: number }
}

// What this chat last saw of a node before this call: its text (the latest
// earlier readNode result, or createNode/updateNodeContent content) and its
// name (readNode/createNode/renameNode). Nothing persists the old text
// server-side (adding it to the tool output would double the tokens sent back
// to the model), so an edit with no earlier sighting in the chat shows no
// diff; the name also covers tools whose output omits it (move, archive, ...).
const DIFF_MAX_ROWS = 200

// A plain-text glimpse of a doc/file/email body: markdown line markers
// (#, >, -, *) dropped, whitespace collapsed, capped.
const plainPreview = (text: string): string =>
  text
    .replace(/^[\s#>*-]+/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
const earlierSighting = (
  nodeId: string
): { content?: string; name?: string } => {
  const seen: { content?: string; name?: string } = {}
  const self = toRaw(props.tool)
  for (const message of botChat?.messages.value ?? []) {
    for (const segment of message.segments ?? []) {
      if (segment.kind !== "tool") continue
      const tool = toRaw(segment.tool)
      if (tool === self) return seen
      const input = (tool.input ?? {}) as Record<string, unknown>
      const out = (tool.output ?? {}) as Record<string, unknown>
      if (out.ok !== true) continue
      if (String(out.message ?? "").startsWith("Proposed for review")) continue
      const id = asText(out.nodeId) ?? asText(input.nodeId)
      if (id !== nodeId) continue
      if (tool.name === "readNode") {
        if (typeof out.content === "string") seen.content = out.content
        seen.name = asText(out.name) ?? seen.name
      } else if (tool.name === "createNode") {
        seen.content = asText(input.content) ?? ""
        seen.name = asText(input.name) ?? seen.name
      } else if (tool.name === "renameNode") {
        seen.name = asText(input.name) ?? seen.name
      } else if (
        tool.name === "updateNodeContent" &&
        typeof input.content === "string"
      ) {
        seen.content = input.content
      }
    }
  }
  return seen
}

const NODE_TOOLS = new Set([
  "readNode",
  "createNode",
  "updateNodeContent",
  "renameNode",
  "moveNode",
  "archiveNode",
  "unarchiveNode",
])

const nodeResult = computed<NodeResult | null>(() => {
  const tool = props.tool.name
  if (!NODE_TOOLS.has(tool)) return null
  const out = props.tool.output as Record<string, unknown> | undefined
  if (!out || typeof out !== "object" || typeof out.ok !== "boolean")
    return null
  const input = (props.tool.input ?? {}) as Record<string, unknown>
  const scope = input.scope === "code" ? "code" : "write"
  const cached = (id: string | undefined) => {
    const teamId = currentTeamId.value
    const workspaceId = currentWorkspaceId.value
    return id && teamId && workspaceId
      ? fileTreeStore.getNode(scope, teamId, workspaceId, id)
      : null
  }
  const nodeId = asText(out.nodeId) ?? asText(input.nodeId)
  const node = cached(nodeId)
  const sighting = nodeId ? earlierSighting(nodeId) : {}
  const name =
    asText(out.name) ??
    asText(input.name) ??
    node?.name ??
    sighting.name ??
    t("ai.toolCall.node.untitled")
  const type =
    (out.type ?? input.type ?? node?.type) === "folder" ? "folder" : "file"
  const message = asText(out.message) ?? ""
  // The workflow review gate's success (functions/src/botNodeTools.ts
  // `captureGate`): nothing was written yet, so there's nothing to open.
  // ponytail: keyed on the server's English prefix; give the output a
  // `proposed` flag if that wording ever changes.
  const proposed = message.startsWith("Proposed for review")

  if (!out.ok) return { name, type, detail: message, failed: true, to: null }

  const folder = (id: unknown) =>
    !asText(id) || id === "root"
      ? t("ai.toolCall.node.topLevel")
      : cached(id as string)?.name
  let detail: string
  switch (tool) {
    case "readNode": {
      const content = asText(out.content)
      detail = content ? plainPreview(content) : message
      break
    }
    case "createNode": {
      // Created at the top level reads as just "New file".
      const parent = asText(input.parentId) && folder(input.parentId)
      detail =
        parent && input.parentId !== "root"
          ? t(`ai.toolCall.node.createdIn.${type}`, { folder: parent })
          : t(`ai.toolCall.node.created.${type}`)
      break
    }
    case "updateNodeContent":
      detail = t("ai.toolCall.node.updated")
      break
    case "renameNode":
      detail = t("ai.toolCall.node.renamed")
      break
    case "moveNode": {
      const parent = folder(input.parentId)
      detail = parent
        ? t("ai.toolCall.node.movedTo", { folder: parent })
        : t("ai.toolCall.node.moved")
      break
    }
    case "archiveNode":
      detail = t("ai.toolCall.node.archived")
      break
    case "unarchiveNode":
      detail = t("ai.toolCall.node.restored")
      break
    default:
      return null
  }
  if (proposed) detail = t("ai.toolCall.node.proposed")
  const openable =
    !proposed && !!nodeId && tool !== "archiveNode" && type === "file"
  let diff: NodeResult["diff"]
  const before =
    tool === "updateNodeContent" && !proposed && nodeId
      ? sighting.content
      : undefined
  if (before !== undefined && typeof input.content === "string") {
    const lines = diffLines(before, input.content)
    const added = lines.filter((l) => l.kind === "add").length
    const removed = lines.filter((l) => l.kind === "del").length
    if (added || removed) {
      const hunks = diffHunks(lines)
      diff = {
        hunks:
          hunks.length > DIFF_MAX_ROWS
            ? [...hunks.slice(0, DIFF_MAX_ROWS), null]
            : hunks,
        added,
        removed,
      }
      detail = t("ai.toolCall.node.updatedLines", { added, removed })
    }
  }
  return {
    name,
    type,
    detail,
    failed: false,
    to: openable ? `/${scope}/${nodeId}` : null,
    diff,
  }
})

// ── Connected-app read tools ────────────────────────────────────────────────
//
// Calendar / Drive / GitHub / Gmail lookups all return `{ ok, message, ... }`
// with a list (or one item) of things that live in the app. They share one
// result shape: rows of title + meta line (+ an optional body glimpse), each
// opening the item in its app. The tool row's header already carries the
// app icon, so rows stay bare. `ok: false` shows the server's message as the
// error; an empty list shows the server's "nothing found" message.
interface AppRow {
  key: string
  title: string
  meta: string
  preview?: string
  href: string | null
  /** Unread email. */
  strong?: boolean
}
interface AppResult {
  rows: AppRow[]
  empty: string | null
  error: string | null
}

const objs = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter(
        (x): x is Record<string, unknown> => !!x && typeof x === "object"
      )
    : []
const metaLine = (...parts: (string | null | undefined | false)[]) =>
  parts.filter(Boolean).join(" · ")
const formatWhen = (iso: unknown, allDay = false): string | undefined => {
  if (typeof iso !== "string") return undefined
  // A bare YYYY-MM-DD is a calendar date, not UTC midnight.
  const date = new Date(allDay || iso.length === 10 ? `${iso}T00:00` : iso)
  if (Number.isNaN(date.getTime())) return undefined
  return date.toLocaleString(
    locale.value,
    allDay
      ? { dateStyle: "medium" }
      : { dateStyle: "medium", timeStyle: "short" }
  )
}
const formatRange = (start: unknown, end: unknown, allDay: boolean) => {
  const a = formatWhen(start, allDay)
  const b = formatWhen(end, allDay)
  if (!a) return undefined
  if (allDay) return a
  try {
    // "Jan 3, 2027, 10:00 – 11:00 AM" — shared parts said once.
    return new Intl.DateTimeFormat(locale.value, {
      dateStyle: "medium",
      timeStyle: "short",
    }).formatRange(new Date(start as string), new Date(end as string))
  } catch {
    return b ? `${a} – ${b}` : a
  }
}
const issueRow = (issue: Record<string, unknown>): AppRow => ({
  key: `${asText(issue.repo) ?? ""}#${String(issue.number)}`,
  title: `#${String(issue.number)} ${asText(issue.title) ?? ""}`.trim(),
  meta: metaLine(
    asText(issue.repo),
    issue.isPullRequest
      ? t("ai.toolCall.app.pullRequest")
      : t("ai.toolCall.app.issue"),
    asText(issue.state),
    asText(issue.author),
    typeof issue.commentCount === "number" &&
      issue.commentCount > 0 &&
      t("ai.toolCall.app.comments", issue.commentCount)
  ),
  href: asText(issue.url) ?? null,
})
const emailRow = (email: Record<string, unknown>): AppRow => ({
  key: asText(email.id) ?? "",
  title: asText(email.subject) ?? t("ai.toolCall.app.noSubject"),
  meta: metaLine(asText(email.from), formatWhen(email.date)),
  preview: asText(email.snippet),
  href: asText(email.link) ?? null,
  strong: email.unread === true,
})
const driveRow = (file: Record<string, unknown>): AppRow => ({
  key: asText(file.id) ?? "",
  title: asText(file.name) ?? t("ai.toolCall.node.untitled"),
  meta: metaLine(formatWhen(file.modifiedTime), asText(file.owner)),
  href: asText(file.link) ?? null,
})
// readGitHubFile returns only kind + content; link from the input.
const gitHubFileHref = (input: Record<string, unknown>): string | null => {
  const repo = asText(input.repo)
  if (!repo) return null
  if (/^https?:\/\//.test(repo)) return repo
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null
  const path = asText(input.path)
  return path
    ? `https://github.com/${repo}/blob/${asText(input.ref) ?? "HEAD"}/${path}`
    : `https://github.com/${repo}`
}
const withPreview = (row: AppRow, out: Record<string, unknown>): AppRow => {
  const content = asText(out.content)
  return {
    ...row,
    preview: content
      ? plainPreview(content) +
        (out.truncated === true ? ` ${t("ai.toolCall.app.truncated")}` : "")
      : (asText(out.message) ?? row.preview),
  }
}

const appResult = computed<AppResult | null>(() => {
  const out = props.tool.output as Record<string, unknown> | undefined
  if (!out || typeof out !== "object" || typeof out.ok !== "boolean")
    return null
  const message = asText(out.message) ?? ""
  const input = (props.tool.input ?? {}) as Record<string, unknown>
  let rows: AppRow[]
  switch (props.tool.name) {
    case "googleCalendar":
      rows = objs(out.events).map((event) => ({
        key: asText(event.id) ?? "",
        title: asText(event.summary) ?? t("ai.toolCall.app.noTitle"),
        meta: metaLine(
          formatRange(event.start, event.end, event.allDay === true),
          asText(event.location),
          typeof event.attendeeCount === "number" &&
            event.attendeeCount > 1 &&
            t("ai.toolCall.app.attendees", event.attendeeCount)
        ),
        href: asText(event.link) ?? null,
      }))
      break
    case "googleDrive":
      rows = objs(out.files).map(driveRow)
      break
    case "readDriveFile": {
      const file = objs([out.file])[0]
      rows = file ? [withPreview(driveRow(file), out)] : []
      break
    }
    case "gitHub": {
      const issue = objs([out.issue])[0]
      rows = issue
        ? [
            {
              ...issueRow(issue),
              preview: asText(issue.body) && plainPreview(issue.body as string),
            },
          ]
        : objs(out.issues).map(issueRow)
      break
    }
    case "readGitHubFile": {
      const repo = asText(input.repo) ?? ""
      const path = asText(input.path)
      rows = out.ok
        ? [
            withPreview(
              {
                key: `${repo}/${path ?? ""}`,
                title: path ?? repo,
                meta: metaLine(
                  path && repo,
                  asText(input.ref),
                  out.kind === "dir" && t("ai.toolCall.app.folder")
                ),
                href: gitHubFileHref(input),
              },
              out
            ),
          ]
        : []
      break
    }
    case "googleGmail":
      rows = objs(out.emails).map(emailRow)
      break
    case "readGmailMessage": {
      const email = objs([out.email])[0]
      const files = objs(out.attachments)
      rows = email
        ? [
            withPreview(
              {
                ...emailRow(email),
                meta: metaLine(
                  emailRow(email).meta,
                  files.length > 0 &&
                    t("ai.toolCall.app.attachments", files.length)
                ),
              },
              out
            ),
          ]
        : []
      break
    }
    default:
      return null
  }
  if (!out.ok) return { rows: [], empty: null, error: message }
  return { rows, empty: rows.length ? null : message, error: null }
})

// ── Rejected renderUI form ──────────────────────────────────────────────────
//
// A spec the server refused (`{ ok: false, errors }`). The errors are written
// for the model, which is told to fix them and call again, so the card leads
// with plain words and keeps the errors as small print. When a later accepted
// render of the same surfaceId exists, the retry worked: say so, and don't
// paint the row as failed.
const genuiRejection = computed<{
  title: string | null
  errors: string[]
  retried: boolean
} | null>(() => {
  if (props.tool.name !== GENUI_TOOL_NAME) return null
  const out = props.tool.output as Record<string, unknown> | undefined
  if (out?.ok !== false) return null
  const input = (props.tool.input ?? {}) as Record<string, unknown>
  const surfaceId = asText(input.surfaceId)
  let retried = false
  if (surfaceId) {
    const self = toRaw(props.tool)
    let after = false
    for (const message of botChat?.messages.value ?? []) {
      for (const segment of message.segments ?? []) {
        if (segment.kind !== "tool") continue
        const tool = toRaw(segment.tool)
        if (tool === self) after = true
        else if (
          after &&
          tool.name === GENUI_TOOL_NAME &&
          (tool.input as Record<string, unknown> | undefined)?.surfaceId ===
            surfaceId &&
          (tool.output as Record<string, unknown> | undefined)?.ok === true
        )
          retried = true
      }
    }
  }
  return {
    title: asText(input.title) ?? null,
    errors: Array.isArray(out.errors)
      ? out.errors.filter((e): e is string => typeof e === "string")
      : [],
    retried,
  }
})

// ── Header leading slot: lifecycle status badge ────────────────────────────
//
// One discriminant for the card's whole lifecycle, replacing the old
// implicit "v-else == done". The output-absent states (pending / abandoned /
// running) come first; the rest are "output present" outcomes split into
// error → answered-question → plain done. `abandoned` is an unanswered
// interrupt the conversation has moved past (see `isAbandonedInterrupt`).
// Driving the badge off this single value (rather than a tangle of booleans)
// keeps the icon, tooltip, and styling in one place and makes the partition
// exhaustive — adding a `ToolStatus` member is a compile error in
// `statusBadge` until it's mapped.
type ToolStatus =
  | "pending"
  | "abandoned"
  | "running"
  | "stopped"
  | "resolved"
  | "done"
  | "error"

const isErrorResult = computed<boolean>(() => {
  // summarizeNode surfaces a structured error (its own destructive card).
  if (summarizeOutput.value?.error) return true
  // Connection writes own a dedicated card but still want the error badge on
  // a genuine FAILURE — and explicitly NOT on a deliberate decline (ok:false
  // but `declined`). Decided before the hasCustomDoneRenderer suppression
  // below precisely because that suppression would otherwise hide it.
  // MCP keeps no "failed" outcome (real results vary by server), so its
  // `{ok:false, error}` falls through to the generic probe below.
  if (writeConfirm.value && writeConfirm.value.ns !== "mcpCall")
    return writeConfirm.value.result?.kind === "failed"
  if (delegationOutput.value) return delegationOutput.value.failed
  if (nodeResult.value) return nodeResult.value.failed
  if (genuiRejection.value) return !genuiRejection.value.retried
  if (appResult.value) return appResult.value.error !== null
  // Tools with a dedicated card render their own success/failure story, so
  // we don't second-guess them — only probe the generic fallback path.
  if (hasCustomDoneRenderer.value) return false
  const raw = props.tool.output
  if (!raw || typeof raw !== "object") return false
  const obj = raw as Record<string, unknown>
  // Best-effort: an explicit `ok: false` or a non-empty `error` string —
  // the common conventions for httpWebhook / custom-tool failures.
  // Conservative on purpose: better to miss an odd error shape than to
  // paint a successful call as "Failed".
  if (obj.ok === false) return true
  return typeof obj.error === "string" && obj.error.trim().length > 0
})

const status = computed<ToolStatus>(() => {
  if (isLiveInterrupt.value) return "pending"
  if (isAbandonedInterrupt.value) return "abandoned"
  if (isRunning.value) return "running"
  if (isStopped.value) return "stopped"
  if (isErrorResult.value) return "error"
  if (isResolvedInterrupt.value) return "resolved"
  return "done"
})

// Icon + tooltip per status, as an exhaustive record:
// TypeScript flags a missing key the moment a `ToolStatus` is added, and a
// single lookup keeps ESLint's return-in-computed rule satisfied (a `switch`
// without a `default` trips it even when every case returns). A null icon
// uses the tool's catalog icon; running is conveyed by the title's shimmer.
const STATUS_BADGES: Record<
  ToolStatus,
  { icon: Component | null; tooltipKey: string }
> = {
  pending: { icon: IconCircleHelp, tooltipKey: "ai.toolCall.needsInput" },
  abandoned: {
    icon: IconCircleHelp,
    tooltipKey: "ai.toolCall.unanswered",
  },
  running: { icon: null, tooltipKey: "ai.toolCall.running" },
  stopped: { icon: IconTriangleAlert, tooltipKey: "ai.toolCall.stopped" },
  resolved: { icon: null, tooltipKey: "ai.toolCall.answered" },
  error: { icon: IconTriangleAlert, tooltipKey: "ai.toolCall.failed" },
  done: { icon: null, tooltipKey: "ai.toolCall.done" },
}

const statusBadge = computed(() => STATUS_BADGES[status.value])
const traceIcon = computed(
  () =>
    statusBadge.value.icon ??
    botToolIcon(props.tool.name) ??
    (delegation.value ? IconBot : IconAsterisk)
)

const traceStatus = computed<"pending" | "running" | "error" | undefined>(
  () => {
    if (status.value === "running") return "running"
    if (status.value === "pending") return "pending"
    if (status.value === "error" || status.value === "stopped") return "error"
    return undefined
  }
)
</script>

<template>
  <Trace>
    <TraceCollapsible v-model:open="open">
      <TraceCollapsibleTrigger>
        <TraceLine :status="traceStatus">
          <TraceIcon :title="t(statusBadge.tooltipKey)">
            <AppAvatar
              v-if="delegation?.seed && !statusBadge.icon"
              variant="beam"
              :name="delegation.seed"
              class="size-4"
            />
            <Component :is="traceIcon" v-else />
          </TraceIcon>
          <TraceTitle>
            {{ displayName }}
            <span v-if="usedAccountName" class="text-muted-foreground">
              {{ t("ai.toolCall.usedAccount", { name: usedAccountName }) }}
            </span>
          </TraceTitle>
          <span class="sr-only">{{ t(statusBadge.tooltipKey) }}</span>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent class="select-auto">
        <!-- ============================================================== -->
        <!-- Live interrupt: question + choices form (chat is paused here). -->
        <!-- Rendered with the shadcn Questionnaire: select (click, arrows, -->
        <!-- or letter shortcut) then confirm with Send / Enter. The free-  -->
        <!-- form input joins the same item when `allowOther` is set — only -->
        <!-- the selected control submits under the "answer" name.         -->
        <!-- ============================================================== -->
        <Card v-if="isLiveInterrupt && askQuestionInput">
          <CardContent>
            <Questionnaire
              :items="askQuestionItems"
              shortcuts="letters"
              @submit="onQuestionnaireSubmit"
            >
              <QuestionnaireItem name="answer" required>
                <QuestionnaireTitle>
                  {{ askQuestionInput.question }}
                </QuestionnaireTitle>
                <QuestionnaireChoices>
                  <QuestionnaireChoice
                    v-for="choice in askQuestionInput.choices"
                    :key="choice"
                    :value="choice"
                    :disabled="isSubmitting"
                  >
                    {{ choice }}
                  </QuestionnaireChoice>
                  <QuestionnaireInput
                    v-if="askQuestionInput.allowOther"
                    :placeholder="t('ai.toolCall.customAnswer')"
                    :aria-label="t('ai.toolCall.customAnswer')"
                    :disabled="isSubmitting"
                  />
                </QuestionnaireChoices>
                <QuestionnaireError>
                  {{ t("ai.toolCall.chooseAnswer") }}
                </QuestionnaireError>
              </QuestionnaireItem>
              <QuestionnaireActions>
                <QuestionnaireSubmit :disabled="isSubmitting">
                  <Spinner v-if="isSubmitting" />
                  {{ t("ai.toolCall.send") }}
                </QuestionnaireSubmit>
              </QuestionnaireActions>
            </Questionnaire>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Live connection-write confirmation (AI Elements Confirmation  -->
        <!-- pattern): the strict-validated draft + Cancel / Approve.      -->
        <!-- Approval is stamped server-side onto the tool restart, so     -->
        <!-- nothing is written until the member clicks Approve.           -->
        <!-- ============================================================== -->
        <Item
          v-else-if="isLiveInterrupt && writeConfirm"
          variant="outline"
          size="sm"
        >
          <ItemContent>
            <ItemTitle class="wrap-anywhere">{{
              writeConfirm.title
            }}</ItemTitle>
            <ItemDescription>
              {{ t(`ai.toolCall.${writeConfirm.ns}.confirmHint`) }}
            </ItemDescription>
          </ItemContent>
          <div
            v-if="writeConfirm.details.length > 0"
            class="grid basis-full gap-1 text-sm wrap-anywhere"
          >
            <div
              v-for="(line, index) in writeConfirm.details"
              :key="index"
              :class="WRITE_DETAIL_TONES[line.tone]"
            >
              {{ line.text }}
            </div>
          </div>
          <ItemFooter class="justify-end">
            <Button
              variant="outline"
              size="sm"
              :disabled="submittingDecision !== null"
              @click="submitDecision(false)"
            >
              <Spinner v-if="submittingDecision === 'cancel'" />
              {{ t(`ai.toolCall.${writeConfirm.ns}.cancel`) }}
            </Button>
            <Button
              size="sm"
              :disabled="submittingDecision !== null"
              @click="submitDecision(true)"
            >
              <Spinner v-if="submittingDecision === 'approve'" />
              {{ t(`ai.toolCall.${writeConfirm.ns}.approve`) }}
            </Button>
          </ItemFooter>
        </Item>

        <!-- ============================================================== -->
        <!-- Live interrupt with malformed payload — polite escape hatch. -->
        <!-- ============================================================== -->
        <Item v-else-if="isLiveInterrupt" variant="muted" size="xs">
          <ItemContent>
            <ItemDescription class="text-xs">
              {{ t("ai.toolCall.malformedInterrupt") }}
            </ItemDescription>
          </ItemContent>
        </Item>

        <!-- ============================================================== -->
        <!-- Abandoned interrupt: the user sent another message instead of -->
        <!-- answering, so the chat moved on. Read-only historical result — no -->
        <!-- choice form (resuming a superseded interrupt would fail), just -->
        <!-- the question and a note that it went unanswered. -->
        <!-- ============================================================== -->
        <Card v-else-if="isAbandonedInterrupt && questionText">
          <CardHeader>
            <CardTitle class="wrap-anywhere">{{ questionText }}</CardTitle>
          </CardHeader>
          <CardContent class="text-muted-foreground flex items-center gap-2">
            <IconCircleHelp />
            <span>{{ t("ai.toolCall.unanswered") }}</span>
          </CardContent>
        </Card>

        <!-- Abandoned connection write: the user moved on without deciding, -->
        <!-- so nothing was written. Read-only historical card. -->
        <Card v-else-if="isAbandonedInterrupt && writeConfirm">
          <CardHeader>
            <CardTitle class="wrap-anywhere">{{
              writeConfirm.title
            }}</CardTitle>
            <CardDescription v-if="writeConfirm.subject" class="wrap-anywhere">
              {{ writeConfirm.subject }}
            </CardDescription>
          </CardHeader>
          <CardContent class="text-muted-foreground flex items-center gap-2">
            <IconCircleHelp />
            <span>{{ t(`ai.toolCall.${writeConfirm.ns}.unconfirmed`) }}</span>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Resolved interrupt: the same Questionnaire the user answered, -->
        <!-- read-only, holding ONLY the chosen answer, ticked. -->
        <!-- ============================================================== -->
        <BotPickedAnswer
          v-else-if="isResolvedInterrupt && questionText && interruptAnswer"
          :title="questionText"
          :answers="[interruptAnswer]"
        />

        <!-- ============================================================== -->
        <!-- Connection-write outcome: the REAL write result (or the       -->
        <!-- interim "deciding" state). Owns the declined case too — a     -->
        <!-- deliberate Cancel is `ok: false` but not an error.            -->
        <!-- ============================================================== -->
        <Card v-else-if="writeConfirm?.result">
          <CardHeader v-if="writeConfirm.subject">
            <CardTitle class="wrap-anywhere">{{
              writeConfirm.subject
            }}</CardTitle>
          </CardHeader>
          <CardContent class="flex items-center gap-2">
            <template v-if="writeConfirm.result.kind === 'deciding'">
              <Spinner />
              <span class="text-muted-foreground">
                {{ t(`ai.toolCall.${writeConfirm.ns}.executing`) }}
              </span>
            </template>
            <template v-else-if="writeConfirm.result.kind === 'written'">
              <IconCheck class="text-muted-foreground" />
              <span class="text-foreground">
                {{ t(`ai.toolCall.${writeConfirm.ns}.written`) }}
                <a
                  v-if="writeConfirm.result.link"
                  :href="writeConfirm.result.link"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-link underline-offset-2 hover:underline"
                >
                  {{ writeConfirm.openLabel }}
                </a>
              </span>
            </template>
            <template v-else-if="writeConfirm.result.kind === 'declined'">
              <IconCircleHelp class="text-muted-foreground" />
              <span class="text-muted-foreground">
                {{ t(`ai.toolCall.${writeConfirm.ns}.declined`) }}
              </span>
            </template>
            <template v-else>
              <IconTriangleAlert class="text-destructive" />
              <span class="text-destructive">
                {{ t(`ai.toolCall.${writeConfirm.ns}.failed`) }}
              </span>
            </template>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Running: brief waiting note. Shares the done-state Card -->
        <!-- anatomy so the body's shell doesn't reflow when the result -->
        <!-- arrives — only the inner content swaps. The trigger's -->
        <!-- spinner carries the progress signal at the row level. -->
        <!-- ============================================================== -->
        <!-- Delegation in flight: what the sub-agent was asked. The row's
             "Asking {name}..." shimmer carries the progress. -->
        <Card v-else-if="isRunning && delegationTask">
          <CardContent>
            <AppMarkdown surface="chat" :content="delegationTask" />
          </CardContent>
        </Card>
        <Card v-else-if="isRunning">
          <CardContent class="flex items-center gap-2">
            <Spinner />
            <span class="text-muted-foreground">
              {{ t("ai.toolCall.waitingForReturn") }}
            </span>
          </CardContent>
        </Card>
        <!-- Stopped: the turn ended (stop, failure, deadline) before the -->
        <!-- tool returned, so there's no result to show. -->
        <Card v-else-if="isStopped">
          <CardContent class="text-muted-foreground flex items-center gap-2">
            <IconTriangleAlert class="text-destructive shrink-0" />
            <span>{{ t("ai.toolCall.stoppedNote") }}</span>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Delegation (Subagent pattern): the task as the header, then the -->
        <!-- sub-agent's reply, or why it couldn't give one. -->
        <!-- ============================================================== -->
        <Card v-else-if="delegationOutput">
          <CardHeader v-if="delegationTask">
            <CardDescription class="line-clamp-3">
              {{ delegationTask }}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p v-if="delegationOutput.failed" class="text-destructive">
              {{ delegationOutput.response }}
            </p>
            <AppMarkdown
              v-else
              surface="chat"
              :content="delegationOutput.response"
            />
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- rollDice: dice icon + big number. No input, so no header. -->
        <!-- ============================================================== -->
        <Card v-else-if="tool.name === 'rollDice' && diceOutput !== null">
          <CardContent class="flex items-center gap-2">
            <IconDices class="text-muted-foreground size-8" />
            <div class="flex flex-col">
              <span class="text-foreground text-2xl leading-none font-semibold">
                {{ diceOutput }}
              </span>
              <span class="text-muted-foreground">
                {{ t("ai.toolCall.dice.rolled") }}
              </span>
            </div>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- searchWorkspaceNodes: query (header) + result count, then the -->
        <!-- per-result rows in the body (or an empty state). -->
        <!-- ============================================================== -->
        <Card v-else-if="tool.name === 'searchWorkspaceNodes' && searchOutput">
          <CardHeader v-if="searchInput">
            <CardTitle class="wrap-anywhere"
              >"{{ searchInput.query }}"</CardTitle
            >
            <CardDescription>
              {{
                t("ai.toolCall.search.resultCount", {
                  count: searchOutput.results.length,
                })
              }}
              <template v-if="searchOutput.truncated">
                {{ t("ai.toolCall.search.truncated") }}
              </template>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Empty v-if="searchOutput.results.length === 0" class="py-4">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconSearch />
                </EmptyMedia>
                <EmptyTitle>{{ t("ai.toolCall.search.empty") }}</EmptyTitle>
              </EmptyHeader>
            </Empty>
            <ItemGroup v-else>
              <Item
                v-for="result in searchOutput.results"
                :key="`${result.scope}:${result.nodeId}`"
                variant="outline"
                size="xs"
              >
                <ItemMedia variant="icon">
                  <Component
                    :is="result.type === 'folder' ? IconFolder : IconFileText"
                    class="text-muted-foreground"
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle class="break-all">{{ result.name }}</ItemTitle>
                  <ItemDescription v-if="result.snippet" class="text-xs">
                    {{ result.snippet }}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge variant="secondary">
                    {{ searchScopeLabel(result.scope) }}
                  </Badge>
                </ItemActions>
              </Item>
            </ItemGroup>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- summarizeNode: error variant OR structured summary. -->
        <!-- ============================================================== -->
        <Card
          v-else-if="
            tool.name === 'summarizeNode' &&
            summarizeOutput &&
            summarizeOutput.error
          "
        >
          <CardHeader>
            <CardTitle class="wrap-anywhere">{{
              t("ai.toolCall.summarize.errorTitle")
            }}</CardTitle>
          </CardHeader>
          <CardContent class="text-destructive flex items-center gap-2">
            <IconTriangleAlert />
            <span>{{ summarizeOutput.error }}</span>
          </CardContent>
        </Card>

        <Card v-else-if="tool.name === 'summarizeNode' && summarizeOutput">
          <CardContent class="flex flex-col gap-2">
            <p class="text-foreground">
              {{ summarizeOutput.summary }}
            </p>
            <div
              v-if="summarizeOutput.keyPoints.length > 0"
              class="flex flex-col gap-2"
            >
              <span class="text-muted-foreground text-xs font-medium">
                {{ t("ai.toolCall.summarize.keyPoints") }}
              </span>
              <ul
                class="text-foreground marker:text-muted list-inside list-disc space-y-1"
              >
                <li
                  v-for="(point, idx) in summarizeOutput.keyPoints"
                  :key="idx"
                >
                  {{ point }}
                </li>
              </ul>
            </div>
            <div
              v-if="summarizeOutput.suggestedTags.length > 0"
              class="flex flex-col gap-2"
            >
              <span class="text-muted-foreground text-xs font-medium">
                {{ t("ai.toolCall.summarize.tags") }}
              </span>
              <div class="flex flex-wrap gap-1">
                <Badge
                  v-for="tag in summarizeOutput.suggestedTags"
                  :key="tag"
                  variant="secondary"
                >
                  {{ tag }}
                </Badge>
              </div>
            </div>
          </CardContent>
          <CardFooter
            v-if="summarizeOutput.model"
            class="text-muted-foreground text-xs"
          >
            {{
              t("ai.toolCall.summarize.modelFooter", {
                model: summarizeOutput.model,
              })
            }}
          </CardFooter>
        </Card>

        <!-- ============================================================== -->
        <!-- compareNodes: error variant OR structured comparison. -->
        <!-- ============================================================== -->
        <Card
          v-else-if="
            tool.name === 'compareNodes' && compareOutput && compareOutput.error
          "
        >
          <CardHeader>
            <CardTitle class="wrap-anywhere">{{
              t("ai.toolCall.compare.errorTitle")
            }}</CardTitle>
          </CardHeader>
          <CardContent class="text-destructive flex items-center gap-2">
            <IconTriangleAlert />
            <span>{{ compareOutput.error }}</span>
          </CardContent>
        </Card>

        <Card v-else-if="tool.name === 'compareNodes' && compareOutput">
          <CardHeader v-if="compareInput?.focus">
            <CardTitle class="wrap-anywhere">{{
              compareInput.focus
            }}</CardTitle>
          </CardHeader>
          <CardContent class="flex flex-col gap-2">
            <p v-if="compareOutput.overview" class="text-foreground">
              {{ compareOutput.overview }}
            </p>
            <div class="flex flex-col gap-2">
              <span class="text-muted-foreground text-xs font-medium">
                {{ t("ai.toolCall.compare.agreements") }}
              </span>
              <ul
                v-if="compareOutput.agreements.length > 0"
                class="text-foreground marker:text-muted list-inside list-disc space-y-1"
              >
                <li
                  v-for="(point, idx) in compareOutput.agreements"
                  :key="`a${idx}`"
                >
                  {{ point }}
                </li>
              </ul>
              <span v-else class="text-muted-foreground text-xs">
                {{ t("ai.toolCall.compare.noPoints") }}
              </span>
            </div>
            <div class="flex flex-col gap-2">
              <span class="text-muted-foreground text-xs font-medium">
                {{ t("ai.toolCall.compare.disagreements") }}
              </span>
              <ul
                v-if="compareOutput.disagreements.length > 0"
                class="text-foreground marker:text-muted list-inside list-disc space-y-1"
              >
                <li
                  v-for="(point, idx) in compareOutput.disagreements"
                  :key="`d${idx}`"
                >
                  {{ point }}
                </li>
              </ul>
              <span v-else class="text-muted-foreground text-xs">
                {{ t("ai.toolCall.compare.noPoints") }}
              </span>
            </div>
            <div
              v-if="compareOutput.perNode.length > 0"
              class="flex flex-col gap-2"
            >
              <span class="text-muted-foreground text-xs font-medium">
                {{ t("ai.toolCall.compare.perNode") }}
              </span>
              <ItemGroup>
                <Item
                  v-for="entry in compareOutput.perNode"
                  :key="`${entry.scope}:${entry.nodeId}`"
                  variant="outline"
                  size="xs"
                >
                  <ItemMedia variant="icon">
                    <IconFileText class="text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle class="break-all">{{ entry.name }}</ItemTitle>
                    <ItemDescription v-if="entry.contribution" class="text-xs">
                      {{ entry.contribution }}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Badge variant="secondary">
                      {{ searchScopeLabel(entry.scope) }}
                    </Badge>
                  </ItemActions>
                </Item>
              </ItemGroup>
            </div>
          </CardContent>
          <CardFooter
            v-if="compareOutput.model"
            class="text-muted-foreground text-xs"
          >
            {{
              t("ai.toolCall.compare.modelFooter", {
                model: compareOutput.model,
              })
            }}
          </CardFooter>
        </Card>

        <!-- ============================================================== -->
        <!-- findRelatedNodes: header with result count, then per-node rows. -->
        <!-- Same row layout as searchWorkspaceNodes for visual consistency. -->
        <!-- ============================================================== -->
        <Card v-else-if="tool.name === 'findRelatedNodes' && relatedOutput">
          <CardHeader v-if="relatedInput">
            <CardDescription>
              {{
                t("ai.toolCall.related.resultCount", {
                  count: relatedOutput.results.length,
                })
              }}
              <template v-if="relatedOutput.truncated">
                {{ t("ai.toolCall.related.truncated") }}
              </template>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Empty v-if="relatedOutput.results.length === 0" class="py-4">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconSearch />
                </EmptyMedia>
                <EmptyTitle>{{ t("ai.toolCall.related.empty") }}</EmptyTitle>
              </EmptyHeader>
            </Empty>
            <ItemGroup v-else>
              <Item
                v-for="result in relatedOutput.results"
                :key="`${result.scope}:${result.nodeId}`"
                variant="outline"
                size="xs"
              >
                <ItemMedia variant="icon">
                  <Component
                    :is="result.type === 'folder' ? IconFolder : IconFileText"
                    class="text-muted-foreground"
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle class="break-all">{{ result.name }}</ItemTitle>
                  <ItemDescription v-if="result.snippet" class="text-xs">
                    {{ result.snippet }}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge variant="secondary">
                    {{ searchScopeLabel(result.scope) }}
                  </Badge>
                </ItemActions>
              </Item>
            </ItemGroup>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- browseInternet: query header + grounded answer (markdown) + -->
        <!-- the source links the answer was grounded on. -->
        <!-- ============================================================== -->
        <Card
          v-else-if="tool.name === 'browseInternet' && browseInternetOutput"
        >
          <CardHeader v-if="browseInternetInput">
            <CardTitle class="wrap-anywhere">{{
              browseInternetInput
            }}</CardTitle>
          </CardHeader>
          <CardContent class="flex flex-col gap-2">
            <AppMarkdown
              surface="chat"
              :content="browseInternetOutput.answer"
            />
            <!-- Sources pattern: a collapsed "Used N sources" trace, so the
                 answer stays the focus and the links are one click away. -->
            <Trace v-if="browseInternetOutput.sources.length > 0">
              <TraceCollapsible>
                <TraceCollapsibleTrigger>
                  <TraceLine>
                    <TraceIcon><IconGlobe /></TraceIcon>
                    <TraceTitle>
                      {{
                        t(
                          "ai.toolCall.browse.usedSources",
                          browseInternetOutput.sources.length
                        )
                      }}
                    </TraceTitle>
                  </TraceLine>
                </TraceCollapsibleTrigger>
                <TraceCollapsibleContent class="flex flex-col gap-1.5">
                  <a
                    v-for="source in browseInternetOutput.sources"
                    :key="source.url"
                    :href="source.url"
                    :title="source.url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="hover:text-foreground group/source flex w-fit max-w-full min-w-0 items-center gap-1.5 text-sm transition-colors"
                  >
                    <span class="truncate">{{ source.title }}</span>
                    <IconArrowUpRight
                      class="size-3 shrink-0 transition-transform group-hover/source:translate-x-px group-hover/source:-translate-y-px"
                    />
                  </a>
                </TraceCollapsibleContent>
              </TraceCollapsible>
            </Trace>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Rejected renderUI form: plain words first, the model-facing  -->
        <!-- validation errors as small print.                            -->
        <!-- ============================================================== -->
        <Card v-else-if="genuiRejection">
          <CardHeader>
            <CardTitle class="wrap-anywhere">
              {{ genuiRejection.title ?? t("ai.genui.rejected.untitled") }}
            </CardTitle>
            <CardDescription class="flex items-center gap-2">
              <IconTriangleAlert
                v-if="!genuiRejection.retried"
                class="text-destructive shrink-0"
              />
              {{
                genuiRejection.retried
                  ? t("ai.genui.rejected.retried")
                  : t("ai.genui.rejected.failed")
              }}
            </CardDescription>
          </CardHeader>
          <CardContent v-if="genuiRejection.errors.length">
            <ul
              class="text-muted-foreground flex list-disc flex-col gap-1 ps-4 font-mono text-xs break-words"
            >
              <li v-for="(error, index) in genuiRejection.errors" :key="index">
                {{ error }}
              </li>
            </ul>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Connected-app reads: one row per event / file / issue / email, -->
        <!-- each opening the item in its app.                              -->
        <!-- ============================================================== -->
        <Card v-else-if="appResult">
          <CardContent>
            <p
              v-if="appResult.error || appResult.empty"
              :class="[
                'flex items-center gap-2 text-sm',
                appResult.error ? 'text-destructive' : 'text-muted-foreground',
              ]"
            >
              <IconTriangleAlert v-if="appResult.error" class="shrink-0" />
              {{ appResult.error ?? appResult.empty }}
            </p>
            <ItemGroup v-else>
              <Item
                v-for="row in appResult.rows"
                :key="row.key"
                :as="row.href ? 'a' : 'div'"
                :href="row.href ?? undefined"
                :target="row.href ? '_blank' : undefined"
                :rel="row.href ? 'noopener noreferrer' : undefined"
                variant="outline"
                size="xs"
              >
                <ItemContent>
                  <ItemTitle
                    :class="['wrap-break-word', !row.strong && 'font-normal']"
                  >
                    {{ row.title }}
                  </ItemTitle>
                  <ItemDescription v-if="row.meta" class="text-xs">
                    {{ row.meta }}
                  </ItemDescription>
                  <ItemDescription
                    v-if="row.preview"
                    class="text-foreground/80 text-xs"
                  >
                    {{ row.preview }}
                  </ItemDescription>
                </ItemContent>
                <ItemActions v-if="row.href">
                  <IconArrowUpRight class="text-muted-foreground" />
                </ItemActions>
              </Item>
            </ItemGroup>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Workspace node tools: one row per doc — icon, name, what      -->
        <!-- happened (or the error), and the row opens the doc.           -->
        <!-- ============================================================== -->
        <Card v-else-if="nodeResult">
          <CardContent>
            <Item
              :as="nodeResult.to ? RouterLink : 'div'"
              :to="nodeResult.to ?? undefined"
              variant="outline"
              size="xs"
            >
              <ItemMedia variant="icon">
                <Component
                  :is="nodeResult.type === 'folder' ? IconFolder : IconFileText"
                  class="text-muted-foreground"
                />
              </ItemMedia>
              <ItemContent>
                <ItemTitle class="break-all">{{ nodeResult.name }}</ItemTitle>
                <ItemDescription
                  :class="['text-xs', nodeResult.failed && 'text-destructive']"
                >
                  {{ nodeResult.detail }}
                </ItemDescription>
              </ItemContent>
              <ItemActions v-if="nodeResult.to">
                <IconArrowUpRight class="text-muted-foreground" />
              </ItemActions>
            </Item>
            <!-- The edit as a line diff: changed lines with two lines of -->
            <!-- context; a skipped stretch shows as a dimmed "⋯" row. -->
            <div
              v-if="nodeResult.diff"
              class="mt-2 max-h-72 overflow-auto rounded-2xl border py-1 font-mono text-xs leading-5"
              :aria-label="nodeResult.detail"
              role="group"
            >
              <template
                v-for="(line, index) in nodeResult.diff.hunks"
                :key="index"
              >
                <div
                  v-if="line === null"
                  class="text-muted-foreground/60 px-3 select-none"
                  aria-hidden="true"
                >
                  ⋯
                </div>
                <div
                  v-else
                  :class="[
                    'flex gap-2 px-3 wrap-break-word whitespace-pre-wrap',
                    line.kind === 'add' && 'bg-muted text-foreground',
                    line.kind === 'del' &&
                      'bg-destructive/10 text-muted-foreground',
                    line.kind === 'same' && 'text-muted-foreground',
                  ]"
                >
                  <span class="w-2 shrink-0 select-none" aria-hidden="true">{{
                    line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""
                  }}</span>
                  <span class="min-w-0">{{ line.text || " " }}</span>
                </div>
              </template>
            </div>
          </CardContent>
        </Card>

        <!-- ============================================================== -->
        <!-- Fallback: unknown tool name OR narrower failed. Each payload -->
        <!-- laid out by shape (fields, text, table, JSON for the rest). -->
        <!-- ============================================================== -->
        <Card v-else-if="!hasCustomDoneRenderer">
          <CardContent class="flex flex-col gap-4">
            <p
              v-if="fallbackError"
              class="text-destructive flex items-start gap-2 text-sm"
            >
              <IconTriangleAlert class="mt-0.5 shrink-0" />
              <span class="wrap-break-word">{{ fallbackError }}</span>
            </p>
            <Trace v-if="fallbackError">
              <TraceCollapsible>
                <TraceCollapsibleTrigger>
                  <TraceLine>
                    <TraceTitle>{{ t("ai.toolCall.details") }}</TraceTitle>
                  </TraceLine>
                </TraceCollapsibleTrigger>
                <TraceCollapsibleContent class="flex flex-col gap-4">
                  <section v-if="hasInput" class="flex flex-col gap-2">
                    <h4 class="text-foreground text-sm font-medium">
                      {{ inputLabel }}
                    </h4>
                    <BotToolPayload :value="tool.input" />
                  </section>
                  <section class="flex flex-col gap-2">
                    <h4 class="text-foreground text-sm font-medium">
                      {{ outputLabel }}
                    </h4>
                    <BotToolPayload :value="tool.output" />
                  </section>
                </TraceCollapsibleContent>
              </TraceCollapsible>
            </Trace>
            <template v-else>
              <section v-if="hasInput" class="flex flex-col gap-2">
                <h4 class="text-foreground text-sm font-medium">
                  {{ inputLabel }}
                </h4>
                <BotToolPayload :value="tool.input" />
              </section>
              <section class="flex flex-col gap-2">
                <h4 class="text-foreground text-sm font-medium">
                  {{ outputLabel }}
                </h4>
                <BotToolPayload :value="tool.output" />
              </section>
            </template>
          </CardContent>
        </Card>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>
</template>

<style scoped>
/* Tool results are already grouped by the expandable trace row. Keep the
   Card composition for its internal hierarchy, but remove the nested
   surface so results read as part of the conversation instead of a stack
   of cards. */
:deep([data-slot="card"]) {
  gap: 0.75rem;
  overflow: visible;
  border-radius: 0;
  background-color: transparent;
  padding-block: 0;
  box-shadow: none;
}

:deep([data-slot="card-header"]),
:deep([data-slot="card-content"]),
:deep([data-slot="card-footer"]) {
  padding-inline: 0;
}
</style>
