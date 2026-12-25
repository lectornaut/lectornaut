/**
 * AI config generators — turn a plain-English admin prompt into a
 * ready-to-save agent, custom-tool, or workflow configuration.
 *
 * Three callables, all structured-output generations routed through the
 * shared `runStructuredGeneration` seam (the `output: { schema }` one-shot
 * path, same as `botCompare.ts` and `botSummarize.ts`):
 *
 *   1. `generateTeamAgentConfig`      — Settings → Agents "Prompt" tab.
 *   2. `generateTeamCustomToolConfig` — Settings → Custom tools "Prompt" tab.
 *   3. `generateTeamWorkflowConfig`   — Workflow editor "Prompt" tab.
 *
 * Both:
 *   - Require an authenticated owner/admin (same gate as create/update —
 *     non-admins can't save the result, so they shouldn't be able to burn
 *     model tokens generating it).
 *   - Use the team's configured model (the seam resolves it) so switching
 *     the provider in Settings also routes generation through it.
 *   - NORMALIZE the model's output server-side before returning: clamp
 *     every string to its domain bound and coerce names into the
 *     `/^[a-z][a-zA-Z0-9_]*$/` identifier shape the create/update schemas
 *     enforce. This guarantees the generated draft is always valid and
 *     directly saveable — the client merges it into the editor draft and
 *     the existing Save path accepts it without a second round-trip.
 *
 * The model never sees team data; it only sees the admin's prompt plus
 * the static instructions below. The output is a *draft* — admins review
 * and tweak it in the "Configure" tab before saving.
 */

import { HttpsError, onCall } from "firebase-functions/v2/https"
import { z } from "genkit/beta"
import { requireVerifiedAuth } from "./auth.js"
import { assertAdminRole as assertTeamAdminRole } from "./authGuards.js"
import { loadTeamAgentConfig } from "./botAgentConfig.js"
import { WORKFLOW_UPDATE_MODES } from "./domain.js"
import { GENKIT_OPTS } from "./runtimeConfig.js"
import { aiProviderSecrets } from "./secrets.js"
import { runStructuredGeneration } from "./structuredGeneration.js"
import type { WorkspaceNodeScope } from "./types.js"
import { assertWithinBudget, meterTeamUsage } from "./usageMetering.js"
import { timeZoneSchema } from "./workflowSchedule.js"

// ===========================================================================
// Shared helpers
// ===========================================================================

/**
 * Owner/admin gate (shared role logic — see authGuards.ts + shared/permissions).
 *
 * Generation callables are deliberately NOT audit-logged: they return a
 * draft and mutate nothing — the lifecycle mutation that eventually persists
 * a generated config (createIntegration / createTeamWorkflow) carries the
 * audit entry.
 */
const assertAdminRole = (teamId: string, uid: string) =>
  assertTeamAdminRole(
    teamId,
    uid,
    "Only team owners and admins can generate configurations."
  )

/** Hard cap on the admin's prompt — keeps token cost predictable. */
const PROMPT_MAX = 4000

function readPrompt(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new HttpsError("invalid-argument", "A prompt string is required.")
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new HttpsError("invalid-argument", "Prompt cannot be empty.")
  }
  return trimmed.slice(0, PROMPT_MAX)
}

function readTeamId(raw: unknown): string {
  if (typeof raw !== "string" || !raw) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  return raw
}

const clampText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : ""

/**
 * Coerce a free-text label into the lowercase camelCase identifier the
 * domain schemas require (`/^[a-z][a-zA-Z0-9_]*$/`). The model is asked
 * to produce valid identifiers, but it occasionally returns
 * "Look up customer" or "3D model" — sanitizing here means the generated
 * draft is always saveable rather than tripping the create-callable's
 * regex on Save.
 */
function toIdentifier(raw: unknown, fallback: string, max: number): string {
  const source = typeof raw === "string" ? raw : ""
  // Split on any non-alphanumeric run, then camelCase the words.
  const words = source
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
  if (words.length === 0 || words[0] === "") return fallback
  const camel =
    words[0].toLowerCase() +
    words
      .slice(1)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("")
  // Drop any leading character that isn't a letter (e.g. a leading digit),
  // then strip anything outside the allowed identifier alphabet.
  const cleaned = camel.replace(/^[^a-zA-Z]+/, "").replace(/[^a-zA-Z0-9_]/g, "")
  if (!cleaned || !/^[a-z]/.test(cleaned)) return fallback
  return cleaned.slice(0, max)
}

// ===========================================================================
// Bounds (mirror the canonical create-schema bounds so generated drafts
// validate on Save). Keep in sync with the integration write schemas in
// integrations.ts (server) and the *IntegrationSpec/Draft schemas in
// src/schemas/domain.ts (client).
// ===========================================================================

const AGENT_BOUNDS = {
  name: 40,
  description: 200,
  avatarSeed: 40,
  systemPromptBase: 4000,
  promptSuffix: 2000,
} as const

const TOOL_BOUNDS = {
  name: 40,
  displayName: 60,
  description: 500,
  avatarSeed: 40,
  fieldsMax: 10,
  fieldName: 40,
  fieldDescription: 200,
  httpUrl: 2048,
  httpHeaderName: 80,
  httpHeaderValue: 1000,
  httpHeadersMax: 20,
  httpBody: 8000,
  httpResponseBytesDefault: 16384,
  httpTimeoutMsDefault: 10000,
  constantValue: 8000,
  promptTemplate: 4000,
  workspaceSearchLimitDefault: 5,
  workspaceSearchFilter: 200,
} as const

// ===========================================================================
// Generation config — moderate temperature for a little creativity while
// keeping the structured shape stable. Independent of the team's chat
// temperature (which is tuned for conversation, not config drafting).
// ===========================================================================

const GENERATION_TEMPERATURE = 0.7
const MIN_OUTPUT_TOKENS = 2048

/**
 * Resolve the team's model wire-name + the per-call sampling knobs.
 * `runStructuredGeneration` resolves the model + assembles the provider-aware
 * config from `sampling`, so this returns the raw pieces rather than a
 * pre-built model/config pair.
 */
async function resolveGenerationContext(teamId: string) {
  const agentConfig = await loadTeamAgentConfig(teamId)
  return {
    modelWireName: agentConfig.model,
    sampling: {
      temperature: GENERATION_TEMPERATURE,
      maxOutputTokens: Math.max(agentConfig.maxOutputTokens, MIN_OUTPUT_TOKENS),
    },
  }
}

// ===========================================================================
// Agent generation
// ===========================================================================

/**
 * IMPORTANT: every field below is `.partial()` (optional) on purpose —
 * including the nested `promptSuffixes` / `tools` objects, and the same
 * applies to the tool + workflow schemas further down.
 *
 * Genkit validates the model's response against this schema *after*
 * generation. With required fields, any single property the model omits
 * (it intermittently drops e.g. a nested object, or `outputFields` on the
 * tool schema) makes `ai.generate()` throw `INVALID_ARGUMENT`. That is not
 * an HttpsError, so it surfaces to the browser as an opaque `INTERNAL` —
 * precisely the crash the normalizers in this file exist to prevent.
 *
 * Keeping the schema permissive lets that defensive layer run: `clampText`,
 * `normalizeFields`, `normalizeAction` (and `normalizeWorkflowTrigger`
 * below) default every field, so a partial response still produces a
 * complete, saveable draft. The `.describe()` hints + system prompt still
 * push the model to populate everything; `.partial()` only removes the hard
 * failure for the times it doesn't. (Same rule as the chat tool-arg
 * schemas — keep the model-facing schema loose, normalize in the handler.)
 */
const generatedAgentZod = z
  .object({
    name: z
      .string()
      .describe(
        "Short, human-friendly agent name (max 40 chars), e.g. 'Researcher' " +
          "or 'Release Notes Writer'. Title Case, no quotes."
      ),
    description: z
      .string()
      .describe(
        "One sentence (max 200 chars) describing what this agent specializes " +
          "in, so teammates know when to pick it."
      ),
    avatarSeed: z
      .string()
      .describe(
        "A single short word used to seed a generative avatar. Usually the " +
          "agent's name or a closely related word. May be empty."
      ),
    systemPromptBase: z
      .string()
      .describe(
        "The agent's full system prompt (max 4000 chars). Write in the second " +
          "person ('You are ...'). Define the persona, tone, scope, and any " +
          "constraints. Be specific and directly actionable for the model."
      ),
    promptSuffixes: z
      .object({
        auto: z
          .string()
          .describe(
            "Extra guidance appended in 'auto' mode (model decides when to " +
              "use tools). Empty unless mode-specific guidance genuinely helps."
          ),
        agent: z
          .string()
          .describe(
            "Extra guidance for 'agent' mode (autonomous multi-step work). " +
              "Empty unless useful."
          ),
        manual: z
          .string()
          .describe(
            "Extra guidance for 'manual' mode (user drives each step). Empty " +
              "unless useful."
          ),
      })
      .partial()
      .describe("Per-chat-mode suffixes appended after the system prompt."),
    tools: z
      .object({
        rollDice: z.boolean().describe("Random dice rolls (demo)."),
        browseInternet: z
          .boolean()
          .describe(
            "Live web search via Google Search for current/external facts."
          ),
        askQuestion: z
          .boolean()
          .describe("Ask the user a clarifying question mid-turn."),
        searchWorkspaceNodes: z
          .boolean()
          .describe("Search the team's workspace notes and files."),
        summarizeNode: z
          .boolean()
          .describe("Summarize a workspace file or folder."),
      })
      .partial()
      .describe(
        "Which built-in tools this agent should be able to call. Enable only " +
          "the ones relevant to its purpose. For most knowledge-work agents, " +
          "enable searchWorkspaceNodes and summarizeNode; enable browseInternet " +
          "for agents that need current or external information; enable " +
          "rollDice only when clearly relevant to the described " +
          "purpose."
      ),
  })
  .partial()

const AGENT_SYSTEM_INSTRUCTIONS =
  "You configure custom AI agents for Lectornaut, a team workspace whose " +
  "members chat with an AI assistant. The workspace stores two kinds of " +
  "nodes — 'write' (rich-text documents) and 'code' (source files) in " +
  "folders — and agents can ground answers in them with the " +
  "searchWorkspaceNodes and summarizeNode tools. A team admin will " +
  "describe the agent (persona) they want. Produce a single, complete, " +
  "ready-to-use agent configuration that matches the requested intent. " +
  "Write a strong, specific system prompt — this is the most important " +
  "field; when the agent's work involves team knowledge, instruct it to " +
  "ground answers in the workspace rather than guessing. Keep the name and " +
  "description concise. Only enable tools that serve the agent's stated " +
  "purpose, and do not invent capabilities the tools don't provide. " +
  "rollDice is a demo tool — leave it off unless the admin explicitly " +
  "asks for it."

interface GeneratedAgentConfig {
  name: string
  description: string
  avatarSeed: string
  systemPromptBase: string
  promptSuffixes: { auto: string; agent: string; manual: string }
  tools: {
    rollDice: boolean
    browseInternet: boolean
    askQuestion: boolean
    searchWorkspaceNodes: boolean
    summarizeNode: boolean
  }
  model: string
}

interface GenerateConfigRequest {
  teamId: string
  prompt: string
}

export const generateTeamAgentConfig = onCall<GenerateConfigRequest>(
  {
    ...GENKIT_OPTS,
    secrets: aiProviderSecrets,
    enforceAppCheck: true,
  },
  async (request): Promise<GeneratedAgentConfig> => {
    const auth = requireVerifiedAuth(request.auth)
    const teamId = readTeamId(request.data?.teamId)
    const prompt = readPrompt(request.data?.prompt)

    await assertAdminRole(teamId, auth.uid)
    await assertWithinBudget(teamId)

    const { modelWireName, sampling } = await resolveGenerationContext(teamId)

    const output = await runStructuredGeneration({
      model: modelWireName,
      system: AGENT_SYSTEM_INSTRUCTIONS,
      prompt,
      output: generatedAgentZod,
      sampling,
      onUsage: meterTeamUsage(teamId, modelWireName),
    })

    if (!output) {
      throw new HttpsError(
        "internal",
        "The model didn't return a valid configuration. Try rephrasing your prompt."
      )
    }

    return {
      name: clampText(output.name, AGENT_BOUNDS.name).trim() || "New agent",
      description: clampText(output.description, AGENT_BOUNDS.description),
      avatarSeed: clampText(output.avatarSeed, AGENT_BOUNDS.avatarSeed),
      systemPromptBase:
        clampText(output.systemPromptBase, AGENT_BOUNDS.systemPromptBase) ||
        "You are a focused assistant.",
      promptSuffixes: {
        auto: clampText(output.promptSuffixes?.auto, AGENT_BOUNDS.promptSuffix),
        agent: clampText(
          output.promptSuffixes?.agent,
          AGENT_BOUNDS.promptSuffix
        ),
        manual: clampText(
          output.promptSuffixes?.manual,
          AGENT_BOUNDS.promptSuffix
        ),
      },
      tools: {
        rollDice: output.tools?.rollDice !== false,
        browseInternet: output.tools?.browseInternet !== false,
        askQuestion: output.tools?.askQuestion !== false,
        searchWorkspaceNodes: output.tools?.searchWorkspaceNodes !== false,
        summarizeNode: output.tools?.summarizeNode !== false,
      },
      model: modelWireName,
    }
  }
)

// ===========================================================================
// Custom-tool generation
// ===========================================================================

// Permissive for the same reason as `generatedAgentZod` above: `normalizeFields`
// / `normalizeAction` default any field the model omits, so a strict schema
// would only turn those omissions into opaque INTERNAL crashes on the client.
const generatedFieldZod = z
  .object({
    name: z
      .string()
      .describe(
        "Field name as a lowercase camelCase identifier (letters, digits, " +
          "underscores; starts with a lowercase letter), e.g. 'customerId'."
      ),
    type: z
      .enum(["string", "number", "boolean"])
      .describe("The field's primitive type."),
    description: z
      .string()
      .describe("What this field means — shown to the model (max 200 chars)."),
    required: z
      .boolean()
      .describe("Whether the model must always provide this field."),
  })
  .partial()

/**
 * Flat action shape the model fills. Deliberately NOT a discriminated
 * union: a flat object with all fields present is far more reliable across
 * Gemini / Claude / OpenAI structured-output backends than a `oneOf`.
 * `normalizeAction` collapses it to the strict `ICustomToolAction` based
 * on `kind`, discarding the irrelevant fields and applying numeric
 * defaults the model never sees.
 */
const generatedActionZod = z
  .object({
    kind: z
      .enum(["httpWebhook", "constant", "promptTemplate", "workspaceSearch"])
      .describe(
        "How the tool runs. Prefer 'constant', 'promptTemplate', or " +
          "'workspaceSearch'. Choose 'httpWebhook' ONLY when the admin " +
          "explicitly references an external HTTP API endpoint."
      ),
    url: z
      .string()
      .describe("httpWebhook only: the endpoint URL. Empty for other kinds."),
    method: z
      .enum(["GET", "POST", "PUT", "PATCH", "DELETE"])
      .describe("httpWebhook only: HTTP method. Default POST."),
    headers: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .describe("httpWebhook only: request headers. Empty array if none."),
    bodyTemplate: z
      .string()
      .describe(
        "httpWebhook only: request body. May reference inputs with " +
          "{{fieldName}}. Empty for GET or other kinds."
      ),
    constantValue: z
      .string()
      .describe(
        "constant only: a JSON string the tool always returns, e.g. " +
          '\'{ "status": "ok" }\'. Empty for other kinds.'
      ),
    prompt: z
      .string()
      .describe(
        "promptTemplate only: the sub-prompt to run. Reference inputs with " +
          "{{fieldName}}. Empty for other kinds."
      ),
    scope: z
      .enum(["code", "write", "any"])
      .describe(
        "workspaceSearch only: restrict to 'code' nodes, 'write' nodes, or " +
          "'any'. Use 'any' when unsure."
      ),
    filterHint: z
      .string()
      .describe(
        "workspaceSearch only: a short topic hint baked into the search, e.g. " +
          "'onboarding docs'. Empty for other kinds."
      ),
  })
  .partial()

const generatedToolZod = z
  .object({
    name: z
      .string()
      .describe(
        "Wire name the model calls — lowercase camelCase identifier (letters, " +
          "digits, underscores; starts lowercase), e.g. 'lookupCustomer'."
      ),
    displayName: z
      .string()
      .describe("Human-friendly label shown in lists (max 60 chars)."),
    description: z
      .string()
      .describe(
        "Written FOR THE MODEL (max 500 chars): when to call this tool and " +
          "what it returns. Clear descriptions improve tool selection."
      ),
    avatarSeed: z
      .string()
      .describe("A short word to seed the avatar. Usually the display name."),
    inputFields: z
      .array(generatedFieldZod)
      .describe("Parameters the model passes when calling (up to 10)."),
    outputFields: z
      .array(generatedFieldZod)
      .describe("Documents what the tool returns to the model (up to 10)."),
    action: generatedActionZod.describe("How the tool executes."),
  })
  .partial()

const TOOL_SYSTEM_INSTRUCTIONS =
  "You configure custom tools for Lectornaut, a team workspace whose AI " +
  "assistant can call admin-authored tools during chats. A team admin will " +
  "describe the tool they want. Produce a single, complete, ready-to-use " +
  "tool configuration. The model-facing description and the input/output " +
  "field definitions are the most important parts — make them precise. " +
  "Choose the simplest action 'kind' that satisfies the intent: prefer " +
  "'constant' for stubs/canned data, 'promptTemplate' for LLM-derived " +
  "answers, and 'workspaceSearch' for canned searches over the team's " +
  "content. Only choose 'httpWebhook' when the admin clearly references an " +
  "external API. Field names and the tool name must be lowercase camelCase " +
  "identifiers."

type NormalizedAction =
  | {
      kind: "httpWebhook"
      url: string
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
      headers: { name: string; value: string }[]
      bodyTemplate: string
      maxResponseBytes: number
      timeoutMs: number
    }
  | { kind: "constant"; value: string }
  | { kind: "promptTemplate"; prompt: string; model: string | null }
  | {
      kind: "workspaceSearch"
      scope: WorkspaceNodeScope | null
      defaultLimit: number
      filterHint: string
    }

interface NormalizedField {
  name: string
  type: "string" | "number" | "boolean"
  description: string
  required: boolean
}

interface GeneratedToolConfig {
  name: string
  displayName: string
  description: string
  avatarSeed: string
  inputSchema: { fields: NormalizedField[] }
  outputSchema: { fields: NormalizedField[] }
  action: NormalizedAction
  model: string
}

type RawAction = z.infer<typeof generatedActionZod>
type RawField = z.infer<typeof generatedFieldZod>

function normalizeFields(raw: RawField[] | undefined): NormalizedField[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, TOOL_BOUNDS.fieldsMax).map((field, index) => ({
    name: toIdentifier(field?.name, `field${index + 1}`, TOOL_BOUNDS.fieldName),
    type:
      field?.type === "number" || field?.type === "boolean"
        ? field.type
        : "string",
    description: clampText(field?.description, TOOL_BOUNDS.fieldDescription),
    required: field?.required === true,
  }))
}

function normalizeAction(raw: RawAction | undefined): NormalizedAction {
  const kind = raw?.kind
  switch (kind) {
    case "httpWebhook":
      return {
        kind: "httpWebhook",
        url: clampText(raw?.url, TOOL_BOUNDS.httpUrl),
        method:
          raw?.method === "GET" ||
          raw?.method === "PUT" ||
          raw?.method === "PATCH" ||
          raw?.method === "DELETE"
            ? raw.method
            : "POST",
        headers: Array.isArray(raw?.headers)
          ? raw.headers
              .slice(0, TOOL_BOUNDS.httpHeadersMax)
              .map((h) => ({
                name: clampText(h?.name, TOOL_BOUNDS.httpHeaderName),
                value: clampText(h?.value, TOOL_BOUNDS.httpHeaderValue),
              }))
              .filter((h) => h.name.length > 0)
          : [],
        bodyTemplate: clampText(raw?.bodyTemplate, TOOL_BOUNDS.httpBody),
        maxResponseBytes: TOOL_BOUNDS.httpResponseBytesDefault,
        timeoutMs: TOOL_BOUNDS.httpTimeoutMsDefault,
      }
    case "promptTemplate": {
      const prompt = clampText(raw?.prompt, TOOL_BOUNDS.promptTemplate)
      return {
        kind: "promptTemplate",
        // `prompt` is required (min 1) by the create schema; fall back to a
        // generic instruction so the generated draft stays saveable.
        prompt: prompt || "Respond to the request using the provided inputs.",
        model: null,
      }
    }
    case "workspaceSearch":
      return {
        kind: "workspaceSearch",
        scope:
          raw?.scope === "code" || raw?.scope === "write" ? raw.scope : null,
        defaultLimit: TOOL_BOUNDS.workspaceSearchLimitDefault,
        filterHint: clampText(
          raw?.filterHint,
          TOOL_BOUNDS.workspaceSearchFilter
        ),
      }
    case "constant":
    default: {
      const value = clampText(raw?.constantValue, TOOL_BOUNDS.constantValue)
      return { kind: "constant", value: value || '{ "ok": true }' }
    }
  }
}

export const generateTeamCustomToolConfig = onCall<GenerateConfigRequest>(
  {
    ...GENKIT_OPTS,
    secrets: aiProviderSecrets,
    enforceAppCheck: true,
  },
  async (request): Promise<GeneratedToolConfig> => {
    const auth = requireVerifiedAuth(request.auth)
    const teamId = readTeamId(request.data?.teamId)
    const prompt = readPrompt(request.data?.prompt)

    await assertAdminRole(teamId, auth.uid)
    await assertWithinBudget(teamId)

    const { modelWireName, sampling } = await resolveGenerationContext(teamId)

    const output = await runStructuredGeneration({
      model: modelWireName,
      system: TOOL_SYSTEM_INSTRUCTIONS,
      prompt,
      output: generatedToolZod,
      sampling,
      onUsage: meterTeamUsage(teamId, modelWireName),
    })

    if (!output) {
      throw new HttpsError(
        "internal",
        "The model didn't return a valid configuration. Try rephrasing your prompt."
      )
    }

    const name = toIdentifier(output.name, "customTool", TOOL_BOUNDS.name)
    return {
      name,
      displayName:
        clampText(output.displayName, TOOL_BOUNDS.displayName) || name,
      description:
        clampText(output.description, TOOL_BOUNDS.description) ||
        "Describe when the model should call this tool.",
      avatarSeed: clampText(output.avatarSeed, TOOL_BOUNDS.avatarSeed),
      inputSchema: { fields: normalizeFields(output.inputFields) },
      outputSchema: { fields: normalizeFields(output.outputFields) },
      action: normalizeAction(output.action),
      model: modelWireName,
    }
  }
)

// ===========================================================================
// Workflow generation
// ===========================================================================

const WORKFLOW_BOUNDS = {
  name: 120,
  description: 500,
  avatarSeed: 40,
  instructions: 8000,
  additionalPrompt: 2000,
} as const

/**
 * Flat trigger shape the model fills. Like `generatedActionZod`, this is a
 * single object with every field present rather than a discriminated union —
 * far more reliable across Gemini / Claude / OpenAI structured-output
 * backends than a `oneOf`. `normalizeWorkflowTrigger` collapses it to the
 * strict `WorkflowTrigger` based on `type`, discarding the irrelevant fields
 * and clamping every number to its domain bound.
 */
// Permissive like the agent/tool schemas above — `normalizeWorkflowTrigger`
// and `clampText` default every field, so model omissions normalize rather
// than throwing INVALID_ARGUMENT (→ opaque INTERNAL) out of `ai.generate()`.
const generatedWorkflowTriggerZod = z
  .object({
    type: z
      .enum(["schedule", "event", "manual"])
      .describe(
        "How the workflow fires. 'schedule' = repeats (interval/daily/weekly); " +
          "'event' = runs when 'code' or 'write' content changes; 'manual' = " +
          "only when an admin runs it on demand."
      ),
    scheduleType: z
      .enum(["interval", "daily", "weekly"])
      .describe(
        "schedule only: 'interval' (every N hours), 'daily' (once a day), or " +
          "'weekly' (once a week)."
      ),
    everyHours: z
      .number()
      .describe("schedule+interval only: repeat every N hours (1–720)."),
    dayOfWeek: z
      .number()
      .describe("schedule+weekly only: weekday, 0=Sunday … 6=Saturday."),
    atMinute: z
      .number()
      .describe(
        "schedule+daily/weekly only: local minute-of-day, 0–1439 (e.g. 540 = " +
          "09:00). Never convert it to UTC."
      ),
    timeZone: z
      .string()
      .describe(
        "schedule+daily/weekly only: IANA time zone (e.g. 'Europe/Paris') when " +
          "the request names a place or zone, otherwise an empty string."
      ),
    scope: z
      .enum(["code", "write"])
      .describe(
        "event only: run when 'code' files change or 'write' documents change."
      ),
    debounceMinutes: z
      .number()
      .describe(
        "event only: coalesce a burst of edits into at most one run per N " +
          "minutes (0–1440). Use 30 unless the admin asks otherwise."
      ),
  })
  .partial()

const generatedWorkflowZod = z
  .object({
    name: z
      .string()
      .describe(
        "Short, human-friendly workflow name (max 120 chars), e.g. 'Weekly " +
          "Docs Digest' or 'Keep README in sync'. Title Case, no quotes."
      ),
    description: z
      .string()
      .describe(
        "One sentence (max 500 chars) describing what this workflow does and " +
          "when it runs, so teammates understand it at a glance."
      ),
    avatarSeed: z
      .string()
      .describe(
        "A single short word used to seed a generative avatar for the " +
          "workflow. Usually a keyword from its name (e.g. 'changelog', " +
          "'sync-docs'). May be empty."
      ),
    instructions: z
      .string()
      .describe(
        "The procedure the agent follows on EVERY run (max 8000 chars). This " +
          "is the most important field. The agent runs headless with NO user " +
          "to ask, so write a complete, self-contained, step-by-step procedure " +
          "in the imperative ('Read …', 'Find …', 'Propose edits to …'). State " +
          "explicitly when it should make no changes, and tell it to cite the " +
          "source node id for any edit it proposes."
      ),
    additionalPrompt: z
      .string()
      .describe(
        "Optional extra guidance appended after the instructions (max 2000 " +
          "chars) — tone, output format, or edge cases. Empty unless it " +
          "genuinely helps."
      ),
    targetScope: z
      .enum(["code", "write", "default"])
      .describe(
        "Which tree the agent may edit: 'code' (source files), 'write' " +
          "(documents), or 'default' for the workspace's write tree. Most " +
          "workflows edit 'write'."
      ),
    trigger: generatedWorkflowTriggerZod.describe("When the workflow runs."),
    updateMode: z
      .enum(WORKFLOW_UPDATE_MODES)
      .describe(
        "'require_review' (strongly preferred) stages the agent's edits for an " +
          "admin to approve; 'automatic' applies them unattended. Only choose " +
          "'automatic' when the admin explicitly wants hands-off automation."
      ),
  })
  .partial()

const WORKFLOW_SYSTEM_INSTRUCTIONS =
  "You configure autonomous workflows for Lectornaut, a team workspace whose " +
  "content lives in two trees of nodes — 'write' (rich-text documents) and " +
  "'code' (source files). A workflow is a procedure a team agent runs " +
  "server-side with NO human in the loop: on a schedule, when content " +
  "changes, or on demand. A team admin will describe the automation they " +
  "want. Produce a single, complete, ready-to-use workflow configuration. " +
  "The instructions field matters most — because the agent runs headless and " +
  "cannot ask questions, write a clear, self-contained, step-by-step " +
  "procedure in the imperative and say explicitly when the agent should make " +
  "no changes. Pick the trigger that matches the intent: 'schedule' for " +
  "recurring work, 'event' for 'react when content changes', 'manual' for " +
  "on-demand. Strongly prefer the 'require_review' update mode so an admin " +
  "approves edits before they apply; only choose 'automatic' when the admin " +
  "explicitly wants hands-off automation. Keep the name and description " +
  "concise. You never see team content, so do NOT invent node ids — leave " +
  "grounding to the admin."

/**
 * Structural mirror of `workflows.ts`'s module-private `WorkflowTrigger`
 * (and the client's `WorkflowTriggerInput`). Re-declared here because the
 * source type isn't exported; kept in sync with `triggerSchema`.
 */
type GeneratedWorkflowTrigger =
  | {
      type: "schedule"
      schedule:
        | { type: "interval"; everyHours: number }
        | { type: "daily"; atMinute: number; timeZone: string }
        | {
            type: "weekly"
            dayOfWeek: number
            atMinute: number
            timeZone: string
          }
    }
  | { type: "event"; scope: WorkspaceNodeScope; debounceMinutes: number }
  | { type: "manual" }

interface GeneratedWorkflowConfig {
  name: string
  description: string
  avatarSeed: string
  instructions: string
  additionalPrompt: string
  /** null = the workspace's default `write` tree. */
  targetScope: WorkspaceNodeScope | null
  trigger: GeneratedWorkflowTrigger
  updateMode: "automatic" | "require_review"
  model: string
}

type RawWorkflowTrigger = z.infer<typeof generatedWorkflowTriggerZod>

/** Round + clamp a model-supplied number into [min, max], defaulting NaN. */
const clampInt = (
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number => {
  const n =
    typeof value === "number" && Number.isFinite(value)
      ? Math.round(value)
      : fallback
  return Math.max(min, Math.min(max, n))
}

/**
 * Collapse the flat generated trigger into the strict discriminated union.
 * Mirrors `normalizeAction`: switch on the discriminant, keep only that
 * branch's fields, and clamp/default the numbers the model never sees bounds
 * for. Falls back to `manual` for any unrecognized shape.
 */
function normalizeWorkflowTrigger(
  raw: RawWorkflowTrigger | undefined,
  defaultTimeZone: string
): GeneratedWorkflowTrigger {
  const timeZone =
    timeZoneSchema.safeParse(raw?.timeZone).data ?? defaultTimeZone
  switch (raw?.type) {
    case "schedule":
      switch (raw.scheduleType) {
        case "interval":
          return {
            type: "schedule",
            schedule: {
              type: "interval",
              everyHours: clampInt(raw.everyHours, 1, 720, 24),
            },
          }
        case "weekly":
          return {
            type: "schedule",
            schedule: {
              type: "weekly",
              dayOfWeek: clampInt(raw.dayOfWeek, 0, 6, 1),
              atMinute: clampInt(raw.atMinute, 0, 1439, 540),
              timeZone,
            },
          }
        case "daily":
        default:
          return {
            type: "schedule",
            schedule: {
              type: "daily",
              atMinute: clampInt(raw.atMinute, 0, 1439, 540),
              timeZone,
            },
          }
      }
    case "event":
      return {
        type: "event",
        scope: raw.scope === "code" ? "code" : "write",
        debounceMinutes: clampInt(raw.debounceMinutes, 0, 1440, 30),
      }
    case "manual":
    default:
      return { type: "manual" }
  }
}

export const generateTeamWorkflowConfig = onCall<
  GenerateConfigRequest & { timeZone: string }
>(
  {
    ...GENKIT_OPTS,
    secrets: aiProviderSecrets,
    enforceAppCheck: true,
  },
  async (request): Promise<GeneratedWorkflowConfig> => {
    const auth = requireVerifiedAuth(request.auth)
    const teamId = readTeamId(request.data?.teamId)
    const prompt = readPrompt(request.data?.prompt)
    const timeZone = timeZoneSchema.safeParse(request.data?.timeZone)
    if (!timeZone.success) {
      throw new HttpsError("invalid-argument", "timeZone is invalid.")
    }

    await assertAdminRole(teamId, auth.uid)
    await assertWithinBudget(teamId)

    const { modelWireName, sampling } = await resolveGenerationContext(teamId)

    const output = await runStructuredGeneration({
      model: modelWireName,
      system: WORKFLOW_SYSTEM_INSTRUCTIONS,
      prompt,
      output: generatedWorkflowZod,
      sampling,
      onUsage: meterTeamUsage(teamId, modelWireName),
    })

    if (!output) {
      throw new HttpsError(
        "internal",
        "The model didn't return a valid configuration. Try rephrasing your prompt."
      )
    }

    return {
      name:
        clampText(output.name, WORKFLOW_BOUNDS.name).trim() || "New workflow",
      description: clampText(output.description, WORKFLOW_BOUNDS.description),
      avatarSeed: clampText(output.avatarSeed, WORKFLOW_BOUNDS.avatarSeed),
      instructions:
        clampText(output.instructions, WORKFLOW_BOUNDS.instructions).trim() ||
        "Describe the procedure the agent should follow each run.",
      additionalPrompt: clampText(
        output.additionalPrompt,
        WORKFLOW_BOUNDS.additionalPrompt
      ),
      targetScope:
        output.targetScope === "code" || output.targetScope === "write"
          ? output.targetScope
          : null,
      trigger: normalizeWorkflowTrigger(output.trigger, timeZone.data),
      updateMode:
        output.updateMode === "automatic" ? "automatic" : "require_review",
      model: modelWireName,
    }
  }
)
