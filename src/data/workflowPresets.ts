/**
 * Predefined workflow catalog — the browse-and-toggle templates on the
 * Workflows page. Each preset is a pre-filled instance of the one
 * `workflowSchema` (carrying a non-null `presetKey`); enabling it materializes
 * a real workflow doc via `enableTeamWorkflowPreset`, so predefined and custom
 * workflows validate + run through the exact same path.
 *
 * Every preset here is enable-ready — the only thing that turns one off is the
 * team's own per-preset toggle. (The SEO preset is intentionally omitted:
 * Lectornaut has no public-publishing surface.) Keep this list in sync with the
 * server copy in `functions/src/workflowPresets.ts`.
 */

import type {
  WorkflowTriggerInput,
  WorkflowUpdateModeInput,
} from "@/composables/useFunctions"
import type { ConnectionWorkflow } from "@lectornaut/shared/connectionResources"

export type WorkflowPresetCategory = "self_updating" | "maintenance"

/** A preset's time has no zone: it is read in the zone of whoever enables it. */
type PresetTrigger = ConnectionWorkflow["defaultTrigger"]

export const presetTrigger = (
  { defaultTrigger }: WorkflowPreset,
  timeZone: string
): WorkflowTriggerInput => {
  if (defaultTrigger.type !== "schedule") return defaultTrigger
  const { schedule } = defaultTrigger
  return {
    type: "schedule",
    schedule:
      schedule.type === "interval" ? schedule : { ...schedule, timeZone },
  }
}

export interface WorkflowPreset {
  /** Stable `presetKey` persisted on the materialized workflow doc. */
  key: string
  name: string
  description: string
  /** Stable seed for the materialized workflow's generative avatar. */
  avatarSeed: string
  category: WorkflowPresetCategory
  /** Default procedure the agent follows (authors can edit after enabling). */
  instructions: string
  additionalPrompt?: string
  defaultTrigger: PresetTrigger
  /** Predefined workflows default to human-gated review (cost-bounded). */
  defaultUpdateMode: WorkflowUpdateModeInput
  /** Tree the workflow edits; null = the workspace's `write` tree. */
  defaultTargetScope: "code" | "write" | null
}

export const WORKFLOW_PRESETS: readonly WorkflowPreset[] = [
  // ── Self-updating: keep `write` docs accurate to a source ────────────────
  {
    key: "_sync_docs",
    name: "Sync docs from code changes",
    description:
      "When a code file changes, propose matching edits to the docs that " +
      "describe it, citing the source file.",
    avatarSeed: "sync-docs",
    category: "self_updating",
    instructions: [
      "You keep the workspace's written docs accurate to its code.",
      "1. Read the code node(s) that changed and the related write docs.",
      "2. Identify statements in the docs that the code change has made " +
        "inaccurate (renamed APIs, changed behavior, removed options).",
      "3. Propose minimal edits to the docs that restore accuracy. Cite the " +
        "source code node id for each edit.",
      "4. Do NOT invent features the code doesn't have. If nothing is stale, " +
        "make no changes.",
      "Done when every doc statement about the changed code is accurate.",
    ].join("\n"),
    defaultTrigger: { type: "event", scope: "code", debounceMinutes: 30 },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
  {
    key: "_changelog",
    name: "Draft changelog",
    description:
      "On a schedule, summarize what changed across the workspace since the " +
      "last run into a designated changelog doc.",
    avatarSeed: "changelog",
    category: "self_updating",
    instructions: [
      "You maintain a running changelog.",
      "1. Review the code and write nodes that changed since your last run.",
      "2. Group the changes into a short, dated entry (Added / Changed / " +
        "Fixed / Removed).",
      "3. Prepend the entry to the changelog doc. Keep older entries intact.",
      "Done when the changelog has one new dated entry covering the period, " +
        "or no entry if nothing meaningful changed.",
    ].join("\n"),
    defaultTrigger: {
      type: "schedule",
      schedule: { type: "weekly", dayOfWeek: 1, atMinute: 540 },
    },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
  {
    key: "_drive_digest",
    name: "Google Drive digest",
    description:
      "On a schedule, summarize what changed in your Google Drive since " +
      "the last run. Runs for each member who turns on Run for me, with " +
      "their own Drive; needs the Google Drive app installed.",
    avatarSeed: "drive-digest",
    category: "self_updating",
    instructions: [
      "You report a digest of the member's Google Drive activity.",
      "1. Use the googleDrive tool to find files modified in the last 7 " +
        "days (modifiedAfter), scoped to the folder or query named below " +
        "when one is given.",
      "2. If the tool says Google Drive isn't connected, end the run " +
        "noting that the member must connect Drive under Settings → " +
        "Connections.",
      "3. Read the most relevant changed files with readDriveFile (at most " +
        "5; skip binaries).",
      "4. Reply with ONE dated digest: one line per file — what changed " +
        "or what it now says, with its Drive link.",
      "Done when the reply covers the period, or says nothing meaningful " +
        "changed.",
    ].join("\n"),
    additionalPrompt:
      "Watch scope: <name a Drive folder (id or URL) or a search query " +
      "here; leave as-is to digest everything>.",
    defaultTrigger: {
      type: "schedule",
      schedule: { type: "weekly", dayOfWeek: 1, atMinute: 540 },
    },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
  {
    key: "_conversation_gaps",
    name: "Draft improvements from conversations",
    description:
      "Mine recurring questions from assistant chats to find gaps in the " +
      "docs and propose fill-ins.",
    avatarSeed: "conversation-gaps",
    category: "self_updating",
    instructions: [
      "You improve the docs based on what people actually ask the assistant.",
      "1. Look for recurring questions or confusion in recent assistant " +
        "sessions for this workspace.",
      "2. For each recurring theme not already well covered, propose a new " +
        "doc section or an edit to an existing doc that answers it.",
      "3. Keep additions concise and grounded in existing content; don't " +
        "duplicate what's already documented.",
      "Done when each recurring question has a clear home in the docs.",
    ].join("\n"),
    defaultTrigger: {
      type: "schedule",
      schedule: { type: "weekly", dayOfWeek: 1, atMinute: 540 },
    },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
  // ── Maintenance: routine quality on `write` docs ─────────────────────────
  {
    key: "_grammar",
    name: "Fix grammar & typos",
    description:
      "Correct grammar, spelling, and punctuation in the docs without " +
      "changing meaning.",
    avatarSeed: "grammar",
    category: "maintenance",
    instructions: [
      "You fix grammar, spelling, and punctuation only.",
      "1. Read each target doc.",
      "2. Correct clear grammar, spelling, and punctuation errors.",
      "3. Do NOT rewrite for style, change meaning, or alter product names, " +
        "code identifiers, or technical terms.",
      "Done when the doc is free of grammar/spelling errors with its meaning " +
        "unchanged.",
    ].join("\n"),
    additionalPrompt:
      "Exceptions — never 'correct': product names, trademarks, code " +
      "identifiers, file paths, and intentional technical jargon.",
    defaultTrigger: { type: "event", scope: "write", debounceMinutes: 60 },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
  {
    key: "_style_guide",
    name: "Apply style guide",
    description:
      "Align docs to the team's writing style guide (tone, voice, formatting " +
      "conventions).",
    avatarSeed: "style-guide",
    category: "maintenance",
    instructions: [
      "You apply the team's style guide to the docs.",
      "1. Read each target doc against the style rules below.",
      "2. Adjust tone, voice, heading case, list formatting, and terminology " +
        "to match the rules.",
      "3. Preserve the content's meaning and structure; only change how it's " +
        "expressed.",
      "Done when the doc conforms to every style rule.",
    ].join("\n"),
    additionalPrompt:
      "Style rules: <add your team's rules here, or link a style-guide doc>.",
    defaultTrigger: { type: "event", scope: "write", debounceMinutes: 60 },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
  {
    key: "_repair_links",
    name: "Repair links",
    description:
      "Find broken inline links in the docs and propose fixes or removals.",
    avatarSeed: "repair-links",
    category: "maintenance",
    instructions: [
      "You repair broken links in the docs.",
      "1. Scan each target doc for inline links.",
      "2. Flag links that are clearly broken (malformed, or pointing at a " +
        "node that no longer exists).",
      "3. Propose a corrected target where one is obvious, otherwise propose " +
        "removing the dead link while keeping the surrounding text.",
      "Done when no clearly-broken links remain.",
    ].join("\n"),
    defaultTrigger: {
      type: "schedule",
      schedule: { type: "weekly", dayOfWeek: 1, atMinute: 540 },
    },
    defaultUpdateMode: "require_review",
    defaultTargetScope: "write",
  },
] as const

export const getWorkflowPreset = (key: string): WorkflowPreset | undefined =>
  WORKFLOW_PRESETS.find((p) => p.key === key)
