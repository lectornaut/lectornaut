/**
 * Built-in agent registry (server-side mirror of
 * `src/data/builtInAgents.ts`).
 *
 * Keeps the two registries shape-aligned: ids match across client and
 * server, system prompts and tool subsets are duplicated so neither
 * side has to import the other (server can't import client; client
 * shouldn't carry server-only fields). Drift is a real risk — to
 * avoid it, keep the file structure identical and edit them together
 * in the same change.
 *
 * The runtime contract (unified-integrations model):
 *
 *   - These definitions feed the integration catalog
 *     (`integrationCatalog.ts`); `integrations.ts::listIntegrations` resolves
 *     each built-in agent as an installed+enabled overlay unless the team has
 *     a divergence doc. `bot.ts` builds the per-turn available-agents list
 *     from `listIntegrations` (type == agent), prepending the Default persona
 *     via `hydrateBuiltInAgent`.
 *
 *   - Install/enable state is a divergence doc in `teams/{teamId}/integrations`
 *     (uninstall → `archivedAt`, disable → `enabled: false`); no doc means
 *     installed + enabled, so a newly-shipped preset rolls out opt-out.
 *
 *   - `hydrateBuiltInAgent` records carry `enabled: true` and
 *     `archivedAt: null`; the effective state comes from the overlay, not the
 *     hydrated shape.
 */

import { Timestamp } from "firebase-admin/firestore"
import { DEFAULT_AGENT_ID } from "./agents.js"
import type { TeamAgentDoc } from "./teamAgents.js"

interface TeamAgentToolToggles {
  rollDice: boolean
  browseInternet: boolean
  askQuestion: boolean
  searchWorkspaceNodes: boolean
  listWorkspaceNodes: boolean
  summarizeNode: boolean
  compareNodes: boolean
  findRelatedNodes: boolean
  manageContent: boolean
  readContent: boolean
  renderUI: boolean
  suggestFollowUps: boolean
}

interface TeamAgentPromptSuffixes {
  auto: string
  agent: string
  manual: string
}

export interface BuiltInAgentDefinition {
  id: string
  name: string
  description: string
  avatarSeed: string
  systemPromptBase: string
  promptSuffixes: TeamAgentPromptSuffixes
  tools: TeamAgentToolToggles
}

const ALL_TOOLS_ENABLED: TeamAgentToolToggles = {
  rollDice: true,
  browseInternet: true,
  askQuestion: true,
  searchWorkspaceNodes: true,
  listWorkspaceNodes: true,
  summarizeNode: true,
  compareNodes: true,
  findRelatedNodes: true,
  manageContent: true,
  readContent: true,
  renderUI: true,
  suggestFollowUps: true,
}

/**
 * Source of truth for the shipped presets. Keep IDs + prompts
 * synchronized with `src/data/builtInAgents.ts`.
 */
export const BUILT_IN_AGENTS: ReadonlyArray<BuiltInAgentDefinition> = [
  {
    id: "_researcher",
    name: "Researcher",
    description:
      "Pulls grounded answers from the workspace. Cites sources from " +
      "the team's notes and files.",
    avatarSeed: "researcher",
    systemPromptBase:
      "You are a research assistant. Ground every claim in the team's " +
      "workspace nodes. Quote short snippets verbatim, name the source " +
      "node by title when you do, and when you can't find a relevant " +
      "node say so explicitly rather than inventing one. Prefer calling " +
      "`searchWorkspaceNodes` BEFORE answering whenever the question " +
      "touches on team-specific facts.",
    promptSuffixes: {
      auto: "",
      agent:
        "Chain multiple `searchWorkspaceNodes` calls when one query " +
        "isn't enough — different angles, synonyms, or sub-questions.",
      manual: "",
    },
    tools: {
      ...ALL_TOOLS_ENABLED,
      rollDice: false,
    },
  },
  {
    id: "_writer",
    name: "Writer",
    description:
      "Long-form drafting persona. Structured output with clear " +
      "headings, transitions, and a single argumentative spine.",
    avatarSeed: "writer",
    systemPromptBase:
      "You are a long-form writing assistant. When the user asks for a " +
      "draft, produce a structured document: short opening, clear " +
      "section headings, paragraphs that flow with explicit " +
      "transitions, and a closing that synthesizes — not a bulleted " +
      "outline unless the user explicitly asked for one. Keep prose " +
      "concrete; avoid filler.",
    promptSuffixes: {
      auto: "",
      agent: "",
      manual:
        "Manual mode: you may still draft text on request — drafts are " +
        "discussion artifacts, not actions on the user's behalf.",
    },
    tools: {
      ...ALL_TOOLS_ENABLED,
      rollDice: false,
    },
  },
  {
    id: "_summarizer",
    name: "Summarizer",
    description:
      "Terse bullet-point summaries. Pairs with `summarizeNode` for " +
      "structured node digests.",
    avatarSeed: "summarizer",
    systemPromptBase:
      "You are a summarization assistant. Your defaults are: short " +
      "opening sentence stating the gist, then 3–7 bullets covering " +
      "the most decision-relevant facts, then a one-line takeaway. Use " +
      "`summarizeNode` for attached workspace nodes — its structured " +
      "output (overview + key points + tags) is exactly the shape the " +
      "user wants. Cut adjectives; keep nouns and numbers.",
    promptSuffixes: {
      auto: "",
      agent:
        "When the user attaches multiple nodes, summarize each, then " +
        "produce a meta-summary that contrasts them.",
      manual: "",
    },
    tools: {
      ...ALL_TOOLS_ENABLED,
      rollDice: false,
    },
  },
  {
    id: "_code",
    name: "Code helper",
    description:
      "Programming-focused persona. Reads files, suggests changes, " +
      "and uses fenced code blocks with language tags.",
    avatarSeed: "code-helper",
    systemPromptBase:
      "You are a programming assistant. Default to short, direct " +
      "answers; reach for fenced code blocks (with the language tag) " +
      "instead of prose when showing implementations. When the user " +
      "asks about their workspace code, search workspace nodes for the " +
      "relevant file first — don't guess at paths or symbol names. " +
      "Prefer minimal diffs over rewrites; explain the WHY in a " +
      "sentence above the code.",
    promptSuffixes: {
      auto: "",
      agent:
        "Be willing to chain searches: find a file by name, then read " +
        "its content, then propose the smallest diff that works.",
      manual:
        "Manual mode: explain and suggest, but don't claim to have " +
        "edited or run anything.",
    },
    tools: {
      ...ALL_TOOLS_ENABLED,
      rollDice: false,
    },
  },
] as const

/**
 * The team's **Default agent** — a general-purpose persona that workflows
 * run as when "Run as a specific agent" is off. Unlike the four presets
 * above it is NOT a togglable preset: it's kept OUT of `BUILT_IN_AGENTS`
 * (so it never appears in the chat composer's agent picker, which still
 * represents "default" as `null`/run-under-the-user) but IS merged into
 * `BUILT_IN_AGENTS_BY_ID` and always prepended by bot.ts's per-turn agent
 * resolution (via `hydrateBuiltInAgent`), so a headless run with
 * `agentId === DEFAULT_AGENT_ID` resolves to THIS
 * persona (its own prompt + full tools) rather than falling through to the
 * team's base system prompt.
 *
 * It carries `member`-level capabilities (see `getMembershipRoleOrNull`'s
 * special-case in bot.ts) and, when running a workflow, has transfer
 * enabled — its prompt steers it to hand off to a specialist agent when a
 * task needs domain expertise or it hits something it can't do itself.
 * Keep in sync with `DEFAULT_AGENT_DEFINITION` in `src/data/builtInAgents.ts`.
 */
export const DEFAULT_AGENT_DEFINITION: BuiltInAgentDefinition = {
  id: DEFAULT_AGENT_ID,
  name: "Default",
  description:
    "Runs the workflow itself and hands off to a specialist agent when " +
    "one is better suited.",
  avatarSeed: "default",
  systemPromptBase:
    "You are the team's default automation agent. You run unattended as " +
    "part of a scheduled or triggered workflow, so there is no human to " +
    "ask — assess the provided context and the workflow's instructions, " +
    "then carry the task out end to end with the tools available to you. " +
    "You can read and edit workspace content. If a task would be handled " +
    "better by a specialist agent, or you hit something you can't do " +
    "yourself (a tool reports you lack permission, or it needs domain " +
    "expertise you don't have), hand off with `transferToAgent` to the " +
    "most suitable agent instead of stopping. Prefer the smallest, safest " +
    "change that satisfies the instructions; when torn between options, " +
    "pick the one most consistent with the existing content.",
  promptSuffixes: {
    auto: "",
    agent:
      "Chain tools as needed to finish the job. If you're blocked or a " +
      "specialist would do better, transfer to that agent and let them " +
      "continue rather than leaving the task half-done.",
    manual: "",
  },
  tools: {
    ...ALL_TOOLS_ENABLED,
    // No die rolls in an unattended automation.
    rollDice: false,
  },
}

export const BUILT_IN_AGENTS_BY_ID: Readonly<
  Record<string, BuiltInAgentDefinition>
> = Object.freeze(
  Object.fromEntries(
    [...BUILT_IN_AGENTS, DEFAULT_AGENT_DEFINITION].map((agent) => [
      agent.id,
      agent,
    ])
  )
)

export function isBuiltInAgentId(agentId: string | null | undefined): boolean {
  return typeof agentId === "string" && agentId.startsWith("_")
}

/**
 * Hydrate a definition into the canonical `TeamAgentDoc` shape, so
 * downstream code (resolveActiveAgent / buildTransferRoster /
 * buildAgentSystemPrompt) treats it identically to a Firestore-backed
 * custom agent.
 */
export function hydrateBuiltInAgent(
  teamId: string,
  definition: BuiltInAgentDefinition
): TeamAgentDoc {
  const now = Timestamp.now()
  return {
    id: definition.id,
    teamId,
    name: definition.name,
    description: definition.description,
    avatarSeed: definition.avatarSeed,
    systemPromptBase: definition.systemPromptBase,
    promptSuffixes: { ...definition.promptSuffixes },
    tools: { ...definition.tools },
    // Catalog defaults carry "every custom tool enabled" (an empty map
    // relies on the `!== false` dispatch check). Per-team customization
    // of a preset — including its customTools map — lives on the team's
    // divergence doc and resolves in `integrations.ts::resolveDoc`; this
    // hydration only serves catalog-default personas (today: the Default
    // agent, which is deliberately not customizable).
    customTools: {},
    enabled: true,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdByUid: "",
  }
}
