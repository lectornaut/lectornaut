/**
 * Node summarization — demonstrates Genkit's structured-output schemas
 * across two surfaces:
 *
 *   1. `summarizeNode` callable — a one-shot RPC the inspector's
 *      "Generate" button calls. Does its own auth + membership checks.
 *
 *   2. `summarizeNodeTool` — a chat tool the bot can invoke during a
 *      conversation. Auth is already established at the chat boundary;
 *      the tool reads `teamId` / `workspaceId` from the action context
 *      (the model can't override scope), and the model passes
 *      `scope` / `nodeId` as input — typically picking from the IDs
 *      surfaced in the per-turn attached-context block.
 *
 * Both routes funnel through `runSummarize`, which:
 *
 *   - Loads the node from Firestore.
 *   - Renders the `summarize-node.prompt` dotprompt (frontmatter +
 *     handlebars body in `functions/prompts/`) with the node's
 *     `{ name, isFolder, hasContent, content }`. The prompt body lives
 *     out-of-code because it's an engineering surface — *not* user-
 *     editable like the chat system prompts in Firestore — and benefits
 *     from being version-controlled separately from the dispatch logic.
 *   - The prompt declares `output: { schema: SummarizeNodeOutput }`, so
 *     Genkit converts the Zod shape to the provider's JSON-output
 *     mechanism (Gemini response schema / Claude tool-use / OpenAI JSON
 *     mode), then parses + validates so `.output` is fully typed.
 *
 * The team's `agentConfig.model` chooses which provider does the work
 * regardless of which surface kicked it off.
 */

import { HttpsError, onCall } from "firebase-functions/v2/https"
import { z } from "genkit/beta"
import { createHash } from "node:crypto"
import { requireVerifiedAuth } from "./auth.js"
import { getMembershipRole } from "./bot.js"
import { loadTeamAgentConfig, type BotAgentConfig } from "./botAgentConfig.js"
import { NODE_SCOPES } from "./domain.js"
import { db } from "./firebase.js"
import { ai } from "./genkitClient.js"
import { redactText, type TurnUsage } from "./genkitMiddleware.js"
import { GENKIT_OPTS } from "./runtimeConfig.js"
import { aiProviderSecrets } from "./secrets.js"
import { runStructuredGeneration } from "./structuredGeneration.js"
import { extractPlainText } from "./tiptapText.js"
import type { NodeType, WorkspaceNodeScope } from "./types.js"
import { assertWithinBudget, meterTeamUsage } from "./usageMetering.js"
import { assertNotExcluded } from "./workspaceRoles.js"

// ===========================================================================
// Schemas
// ===========================================================================

const SummarizeNodeInputSchema = z.object({
  teamId: z.string().min(1),
  workspaceId: z.string().min(1),
  scope: z.enum(NODE_SCOPES),
  nodeId: z.string().min(1),
})

type SummarizeNodeInput = z.infer<typeof SummarizeNodeInputSchema>

/**
 * The structured output the model must produce. Each field's `.describe()`
 * flows into the prompt as guidance — Genkit appends "your response must
 * be a JSON object matching ..." with the field descriptions inlined,
 * so well-described schemas double as the prompt's specification.
 *
 * Length bounds are deliberately loose. Tight constraints (e.g.
 * `max(120)` on a `summary` field) sometimes produce parse-time
 * failures when the model produces a slightly-over-budget reply; the
 * caller then has to retry or downgrade to free text. Looser bounds
 * keep the structured path reliable.
 *
 * Registered with `ai.defineSchema(...)` so the `.prompt` file at
 * `functions/prompts/summarize-node.prompt` can reference it by name
 * in its frontmatter (`output: { schema: SummarizeNodeOutput }`).
 * The Zod body stays here — code is the source of truth — and the
 * prompt body lives in the dotprompt file.
 */
const summarizeNodeOutputZod = z.object({
  summary: z
    .string()
    .min(1)
    .max(2000)
    .describe(
      "One paragraph (2–4 sentences) capturing the document's purpose " +
        "and the most important ideas. Plain prose, no bullets."
    ),
  keyPoints: z
    .array(z.string().min(1).max(240))
    .max(5)
    .describe(
      "Three to five short bullet points listing the most important facts " +
        "from the document. Each bullet must stand on its own — readable " +
        "without reading the others. If the document is empty or too thin " +
        "to summarize, return an empty array."
    ),
  suggestedTags: z
    .array(z.string().min(1).max(40))
    .max(8)
    .describe(
      "Three to eight topic tags in kebab-case (e.g. 'auth-flow', " +
        "'sprint-planning'). Prefer specific tags over generic ones."
    ),
})
ai.defineSchema("SummarizeNodeOutput", summarizeNodeOutputZod)

type SummarizeNodeOutput = z.infer<typeof summarizeNodeOutputZod>

/**
 * Input shape rendered into the dotprompt template. The handlebars
 * body branches on `isFolder` / `hasContent`, so we surface those as
 * explicit booleans rather than asking the template to infer them
 * from string presence — cleaner separation between data shape and
 * presentation.
 */
const summarizeNodePromptInputZod = z.object({
  name: z.string(),
  isFolder: z.boolean(),
  hasContent: z.boolean(),
  content: z.string().optional(),
})
ai.defineSchema("SummarizeNodePromptInput", summarizeNodePromptInputZod)

/**
 * Lazy handle to the dotprompt. `ai.prompt(name)` reads the
 * `.prompt` file from `promptDir` (configured in `genkitClient.ts`).
 * Wrapped in a function so the lookup happens after Genkit's prompt
 * directory walker has run — at module-import time it may not yet
 * have completed.
 *
 * The generics on `ai.prompt<>` give the returned `ExecutablePrompt`
 * its narrow `(input, opts) => Promise<...>` signature; we capture
 * the inferred return type so the cache slot doesn't widen back to
 * the defaults.
 */
type SummarizeNodePrompt = ReturnType<
  typeof ai.prompt<
    typeof summarizeNodePromptInputZod,
    typeof summarizeNodeOutputZod
  >
>
let _summarizeNodePrompt: SummarizeNodePrompt | undefined
function getSummarizeNodePrompt(): SummarizeNodePrompt {
  if (!_summarizeNodePrompt) {
    _summarizeNodePrompt = ai.prompt<
      typeof summarizeNodePromptInputZod,
      typeof summarizeNodeOutputZod
    >("summarize-node")
  }
  return _summarizeNodePrompt
}

/**
 * Wire-name of the model included in tool/callable responses for UI
 * transparency. Not part of the structured-output schema itself —
 * tacked on by callers after the model returns.
 */
interface SummarizeNodeResult extends SummarizeNodeOutput {
  model: string
}

// ===========================================================================
// In-process summary cache
// ===========================================================================
//
// Summaries are deterministic for a given (content, model) pair — the
// model + temperature are fixed, the prompt is identical, and the
// schema rejects any model drift. So once we've spent the tokens to
// produce a summary, every subsequent request for the same content
// can return the cached result instead of re-paying the LLM call.
//
// Scope is intentionally per warm function instance: Cloud Functions
// doesn't share memory across instances, but a single user clicking
// "Generate" multiple times routes to the same warm instance (Cloud
// Run sticky scheduling), so the savings land where they matter.
// Cache misses on cold starts are fine — the cost ceiling is one LLM
// call per (content, model) per warm instance lifetime.
//
// Invalidation is implicit: the cache key includes a hash of the
// node's text + name, so any edit produces a fresh key. Archived /
// deleted nodes never reach the cache lookup because `runSummarize`
// throws before getting there.

const SUMMARIZE_CACHE_TTL_MS = 60 * 60 * 1000
const SUMMARIZE_CACHE_MAX_ENTRIES = 200

interface SummarizeCacheEntry {
  result: SummarizeNodeResult
  expiresAt: number
}

const summarizeCache = new Map<string, SummarizeCacheEntry>()

function hashSummarizeContent(name: string, content: string): string {
  // Null byte separates name from body so name="ab", content="c" can't
  // collide with name="a", content="bc". SHA-256 truncated to 16 bytes
  // (32 hex chars) — still ~10^38 keyspace, comfortably collision-free
  // for a 200-entry LRU, and cheaper to compare/store than full digest.
  return createHash("sha256")
    .update(name)
    .update("\x00")
    .update(content)
    .digest("hex")
    .slice(0, 32)
}

function buildSummarizeCacheKey(args: {
  teamId: string
  scope: WorkspaceNodeScope
  nodeId: string
  contentHash: string
  model: string
}): string {
  return `${args.teamId}|${args.scope}|${args.nodeId}|${args.model}|${args.contentHash}`
}

function getCachedSummary(key: string): SummarizeNodeResult | null {
  const entry = summarizeCache.get(key)
  if (!entry) return null
  if (entry.expiresAt < Date.now()) {
    summarizeCache.delete(key)
    return null
  }
  // LRU touch — re-insert moves the key to the end of Map's insertion
  // order, so `keys().next()` evicts the genuinely-oldest entry next.
  summarizeCache.delete(key)
  summarizeCache.set(key, entry)
  return entry.result
}

function setCachedSummary(key: string, result: SummarizeNodeResult): void {
  if (summarizeCache.size >= SUMMARIZE_CACHE_MAX_ENTRIES) {
    const oldestKey = summarizeCache.keys().next().value
    if (oldestKey !== undefined) summarizeCache.delete(oldestKey)
  }
  summarizeCache.set(key, {
    result,
    expiresAt: Date.now() + SUMMARIZE_CACHE_TTL_MS,
  })
}

// ===========================================================================
// Shared implementation
// ===========================================================================

/**
 * Cap the content fed to the model. Same intent as the embedding
 * truncation in `botRag.ts` — long files get a head-of-document
 * summary, which is better than failing the whole call.
 */
const MAX_CONTENT_INPUT_BYTES = 30_000

interface NodeForSummary {
  name: string
  type: NodeType
  content: string
  isArchived: boolean
}

async function loadNodeForSummary(
  input: SummarizeNodeInput
): Promise<NodeForSummary | null> {
  const snap = await db
    .doc(
      `teams/${input.teamId}/workspaces/${input.workspaceId}/${input.scope}/${input.nodeId}`
    )
    .get()
  if (!snap.exists) return null
  const data = snap.data() ?? {}
  const type =
    data.type === "folder" || data.type === "file"
      ? (data.type as NodeType)
      : "file"
  const name = typeof data.name === "string" ? data.name : input.nodeId
  // `write` nodes persist Tiptap JSON in `content`; `code` nodes store
  // raw source. `extractPlainText` flattens the Tiptap tree to text
  // leaves and passes non-JSON content through unchanged, so the model
  // sees actual prose rather than ProseMirror structural noise.
  const rawContent = typeof data.content === "string" ? data.content : ""
  const content = extractPlainText(rawContent)
  const isArchived = data.isArchived === true
  return { name, type, content, isArchived }
}

/**
 * Render the `NodeForSummary` into the dotprompt's input shape. The
 * three branches (folder / empty file / content-bearing file) are
 * expressed in the template via `{{#if isFolder}}` and
 * `{{#if hasContent}}`; this function just supplies the booleans
 * plus the trimmed content.
 */
function buildSummarizePromptInput(
  node: NodeForSummary
): z.infer<typeof summarizeNodePromptInputZod> {
  if (node.type === "folder") {
    return { name: node.name, isFolder: true, hasContent: false }
  }
  const trimmedContent = node.content.trim()
  if (!trimmedContent) {
    return { name: node.name, isFolder: false, hasContent: false }
  }
  const truncated =
    node.content.length > MAX_CONTENT_INPUT_BYTES
      ? `${node.content.slice(0, MAX_CONTENT_INPUT_BYTES)}\n\n[...content truncated...]`
      : node.content
  return {
    name: node.name,
    isFolder: false,
    hasContent: true,
    content: truncated,
  }
}

/**
 * Core summarization. Loads the node, builds the prompt, calls the
 * model with the structured-output schema, returns the parsed payload
 * plus the wire-name of the model used.
 *
 * Throws `HttpsError` for branches the callable's wrapper would surface
 * to the client (`not-found`, `failed-precondition`, `internal`). The
 * tool wrapper catches these and converts them into a friendlier
 * tool-result shape so a missing-node mistake doesn't break the chat
 * turn — the model sees an error message and can apologize / retry.
 */
async function runSummarize(
  input: SummarizeNodeInput,
  // Optional preloaded config — the callable already loads it to enforce
  // the inspector feature gate, so it passes the same object through to
  // avoid a second Firestore read. The chat-tool path omits it and we
  // load lazily here.
  preloadedConfig?: BotAgentConfig,
  // In a chat turn, the turn's meter (also feeds Workflows per-run usage).
  meter?: (model: string, usage: TurnUsage) => void
): Promise<SummarizeNodeResult> {
  const node = await loadNodeForSummary(input)
  if (!node) {
    throw new HttpsError("not-found", "Node not found.")
  }
  if (node.isArchived) {
    // Archived nodes are hidden from most callers; refuse to summarize
    // so callers don't accidentally surface stale content.
    throw new HttpsError("failed-precondition", "Node is archived.")
  }

  const agentConfig =
    preloadedConfig ?? (await loadTeamAgentConfig(input.teamId))

  // Cache lookup happens AFTER the node read (so we can hash content)
  // and BEFORE the LLM call (where the savings come from). Hashing
  // costs ~microseconds for a 30KB node; the LLM call costs seconds +
  // tokens — the ordering is the whole point.
  const contentHash = hashSummarizeContent(node.name, node.content)
  const cacheKey = buildSummarizeCacheKey({
    teamId: input.teamId,
    scope: input.scope,
    nodeId: input.nodeId,
    contentHash,
    model: agentConfig.model,
  })
  const cached = getCachedSummary(cacheKey)
  if (cached) return cached

  const promptInput = buildSummarizePromptInput(node)

  // Dotprompt invocation through the shared one-shot seam: the `.prompt`
  // file owns the messages + base config (temperature 0.3) and its own
  // output schema; `runStructuredGeneration` resolves the team-selected
  // model, assembles the per-call config (fixed temperature 0.3 —
  // summaries hug the source),
  // and attaches the middleware stack. The seam returns `unknown` for the
  // dotprompt shape (the prompt owns the schema), so we re-assert the
  // dotprompt's output type here exactly as before.
  const output = (await runStructuredGeneration({
    model: agentConfig.model,
    dotprompt: getSummarizeNodePrompt(),
    input: promptInput,
    sampling: {
      temperature: 0.3,
      maxOutputTokens: agentConfig.maxOutputTokens,
    },
    onUsage: meter
      ? (u) => meter(agentConfig.model, u)
      : meterTeamUsage(input.teamId, agentConfig.model),
  })) as SummarizeNodeOutput | undefined

  if (!output) {
    // Schema validation failed — model produced something Genkit
    // couldn't reconcile against the Zod shape. Rare but worth
    // surfacing distinctly so the caller can offer a retry.
    throw new HttpsError(
      "internal",
      "Model did not produce a valid structured response. Try again."
    )
  }

  const result: SummarizeNodeResult = { ...output, model: agentConfig.model }
  setCachedSummary(cacheKey, result)
  return result
}

// ===========================================================================
// Callable — inspector "Generate" button
// ===========================================================================

/**
 * Summarize a workspace node. Authenticated; caller must be a member of
 * the team. Uses the team's configured model — switching to Claude in
 * Settings → Agents also routes summaries through Claude.
 *
 * Returns the parsed structured object directly (no streaming).
 */
export const summarizeNode = onCall<SummarizeNodeInput>(
  {
    ...GENKIT_OPTS,
    secrets: aiProviderSecrets,
    enforceAppCheck: true,
  },
  async (request): Promise<SummarizeNodeResult> => {
    const auth = requireVerifiedAuth(request.auth)

    const parsed = SummarizeNodeInputSchema.safeParse(request.data ?? {})
    if (!parsed.success) {
      throw new HttpsError(
        "invalid-argument",
        `Invalid summarizeNode input: ${parsed.error.message}`
      )
    }
    const input = parsed.data

    // Team membership gate — non-members shouldn't even learn whether
    // the node exists. `getMembershipRole` throws permission-denied.
    await getMembershipRole(input.teamId, auth.uid)
    await assertNotExcluded(input.teamId, input.workspaceId, auth.uid)
    await assertWithinBudget(input.teamId)

    // The inspector's summary surface is always available to members — the
    // membership gate above is the authoritative check (non-members never
    // reach here). Load the team config once and hand it to `runSummarize`
    // so it doesn't re-read.
    const agentConfig = await loadTeamAgentConfig(input.teamId)
    return runSummarize(input, agentConfig)
  }
)

// ===========================================================================
// Tool — chat-driven path
// ===========================================================================
//
// The bot calls this tool when the user asks for a structured summary
// during a chat turn (e.g. "summarize this attached doc"). The tool
// reads `teamId` / `workspaceId` from the action context so the model
// can't reach outside the calling workspace; it accepts `scope` and
// `nodeId` as input so the model can pick which attached node to
// summarize. (The chat's per-turn system prompt surfaces those IDs in
// the rendered context block — see `buildContextPromptBlock`.)

/**
 * Context shape the tool reads from `chat({ context })`. Loose-typed
 * because Genkit erases the context schema at the action boundary;
 * `bot.ts` populates these fields when constructing the chat.
 */
interface SummarizeToolContext {
  teamId?: string
  workspaceId?: string
  meterUsage?: (model: string, usage: TurnUsage) => void
}

const summarizeToolInputSchema = z.object({
  scope: z
    .enum(["code", "write"])
    .describe(
      "Which scope of workspace node to summarize: 'code' for code nodes, " +
        "'write' for write nodes. Match the scope the user attached or is " +
        "currently working in."
    ),
  nodeId: z
    .string()
    .min(1)
    .describe(
      "ID of the workspace node to summarize. When the user has attached a " +
        "node to this turn, pick the node ID surfaced in the attached-context " +
        "block at the top of this conversation."
    ),
})

/**
 * Tool output mirrors the callable's payload so the same Zod shape
 * powers both surfaces. The model-wire-name field gives the chat
 * receipt-style transparency about which provider produced the
 * summary.
 */
const summarizeToolOutputSchema = z.object({
  summary: z.string(),
  keyPoints: z.array(z.string()),
  suggestedTags: z.array(z.string()),
  model: z.string(),
  /**
   * Set when the summary couldn't be produced (missing node, archived,
   * model-output validation failure). The chat-side flow turns thrown
   * errors into structured failures here so the model can apologize
   * or retry instead of crashing the turn.
   */
  error: z
    .string()
    .optional()
    .describe(
      "Human-readable failure reason. Only set when summarization couldn't " +
        "complete — empty otherwise."
    ),
})

export const summarizeNodeTool = ai.defineTool(
  {
    name: "summarizeNode",
    description:
      "Generate a structured summary of a workspace node (file or folder). " +
      "Returns a one-paragraph summary, up to 5 key points, and up to 8 " +
      "kebab-case topic tags. Prefer this tool over writing a free-text " +
      "summary when the user asks for a summary, key points, or tags — " +
      "the structured result persists as a tool card in the chat history " +
      "and matches the inspector's 'Generate' button.\n\n" +
      "Source the `scope` + `nodeId` from either:\n" +
      "  (a) the `_node ref:_` line under each entry in the attached-" +
      "context block at the top of the conversation, when the user has " +
      "attached the node directly, OR\n" +
      "  (b) a `searchWorkspaceNodes` result — when the user references " +
      "a node by name or content but hasn't attached it, first call " +
      "`searchWorkspaceNodes` to locate it, then chain into this tool " +
      "with the matching result's `scope` and `nodeId`.",
    inputSchema: summarizeToolInputSchema,
    outputSchema: summarizeToolOutputSchema,
  },
  async (input, { context }) => {
    const ctx = (context ?? {}) as SummarizeToolContext
    const teamId = ctx.teamId
    const workspaceId = ctx.workspaceId
    if (!teamId || !workspaceId) {
      // Defensive — the chat flow always populates these. If a future
      // code path forgets, return a structured error rather than throw
      // so the model can surface it instead of crashing the turn.
      return {
        summary: "",
        keyPoints: [],
        suggestedTags: [],
        model: "",
        error: "Summarize tool was invoked without workspace context.",
      }
    }

    try {
      const result = await runSummarize(
        {
          teamId,
          workspaceId,
          scope: input.scope,
          nodeId: input.nodeId,
        },
        undefined,
        ctx.meterUsage
      )
      // PII scrub the model's prose output. The summary + keyPoints
      // are free-form text generated FROM the node's content, which
      // may itself have contained emails/phones the model decided to
      // quote or paraphrase. Redaction is centralized via
      // `redactText`. `suggestedTags`
      // are kebab-case identifiers (a model that drifts off-spec
      // could still embed an email, but those would also fail the
      // schema's `.max(40)` per-tag bound), and `model` is a
      // wire-name we control — neither benefits from redaction.
      return {
        ...result,
        summary: redactText(result.summary),
        keyPoints: result.keyPoints.map((point) => redactText(point)),
        error: undefined,
      }
    } catch (err) {
      // `runSummarize` throws `HttpsError`s with helpful codes; convert
      // them into a populated `error` field so the model gets a clear
      // signal it can act on (apologize, ask the user for a different
      // node, etc.) without the chat turn failing.
      const code = err instanceof HttpsError ? err.code : null
      const message =
        code === "not-found"
          ? "Node not found in this workspace."
          : code === "failed-precondition"
            ? "That node is archived — restore it to summarize."
            : code === "internal"
              ? "The model couldn't produce a valid structured summary. Try again."
              : "Couldn't summarize that node."
      return {
        summary: "",
        keyPoints: [],
        suggestedTags: [],
        model: "",
        error: message,
      }
    }
  }
)
