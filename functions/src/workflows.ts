/**
 * Workflows — team automations that run the AI agent server-side on a
 * schedule, in response to a content event, or on demand. There is no
 * logged-in user: each run executes AS a designated team agent (a Member-role
 * team member), under that agent's role, via `runHeadlessAgentTurn` (bot.ts).
 *
 * Topology (no Cloud Tasks — a Firestore collection is the durable queue):
 *
 *   trigger (schedule tick │ node onWrite │ manual callable)
 *        └─ creates …/workspaces/{w}/workflowRuns/{runId}  (status: "queued")
 *              └─ onDocumentCreated → executeWorkflowRun  (the worker)
 *                    └─ runHeadlessAgentTurn(...)  → edits content, persists
 *
 * The worker is idempotent (runIdempotentEvent) and self-contained: a run doc
 * captures the prompt/agent/workspace at enqueue time, so it survives the
 * source workflow being edited mid-flight. Cost is bounded by the per-turn
 * guards already in bot.ts (tool-iteration cap, 90s deadline, output caps)
 * plus the monthly token budget gate inside `runAgentTurn` — an over-budget
 * run lands as `blocked`, never an unbounded spend.
 *
 * Workflows and their run history both persist per-workspace under
 * `teams/{teamId}/workspaces/{workspaceId}/{workflows,workflowRuns}` and are
 * read team-wide via a collectionGroup on the denormalized `teamId`. Both are
 * written server-only (admin SDK); the rules expose member reads for workflows
 * (the picker/automations UI) and admin-only reads for runs. A per-member
 * workflow's opt-ins live in `workflows/{id}/subscribers/{uid}` (readable by
 * that member and admins only) — see the audience block in connectionsCore.ts.
 */

import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore"
import * as logger from "firebase-functions/logger"
import {
  onDocumentCreated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import { onSchedule } from "firebase-functions/v2/scheduler"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { DEFAULT_AGENT_ID } from "./agents.js"
// Call-time-only use (lifecycle audit entries) — any module cycle through
// audit.ts is init-safe: every edge is touched only inside handlers, never
// during module evaluation (same class as audit.ts's blessed call-time
// import from connections.ts).
import { getConnectionResourceProvider } from "@lectornaut/shared/connectionResources"
import type { ConnectionProvider } from "@lectornaut/shared/domain"
import { buildContext, logEvent } from "./audit.js"
import { requireVerifiedAuth } from "./auth.js"
import { assertAdminRole as assertTeamAdminRole } from "./authGuards.js"
import { estimateTokenCostUsd } from "./billingConfig.js"
import {
  getMembershipRoleOrNull,
  readSessionDoc,
  runHeadlessAgentTurn,
  sessionTurnPending,
} from "./bot.js"
import { loadTeamAgentConfig } from "./botAgentConfig.js"
import { CONTEXT_NODE_MAX } from "./botContext.js"
import {
  applyProposedChange,
  type CapturedNodeChange,
  type ResolvedNodeContext,
} from "./botNodeTools.js"
import { BUILT_IN_AGENTS_BY_ID, isBuiltInAgentId } from "./builtInAgents.js"
import { assertConnectionAvailable } from "./connections.js"
import {
  buildWorkflowFingerprint,
  fingerprintWidened,
  MAX_WORKFLOW_SUBSCRIBERS,
  nextFailureStreak,
  runRecipients,
  SUBSCRIBER_FAILURE_LIMIT,
  WORKFLOW_AUDIENCES,
  workflowRunId,
  type WorkflowAudience,
  type WorkflowFingerprint,
  type WorkflowSubscriber,
} from "./connectionsCore.js"
import {
  NODE_SCOPES,
  WORKFLOW_UPDATE_MODES,
  type WorkflowRunStatus,
} from "./domain.js"
import { db } from "./firebase.js"
import { makeEventIdempotencyKey, runIdempotentEvent } from "./idempotency.js"
import { sendNotificationToMany } from "./notifier.js"
import { effectiveRole, RoleGroups } from "./permissions.js"
import { runSessionPlan } from "./privacyCore.js"
import {
  CALLABLE_OPTS,
  GENKIT_OPTS,
  SCHEDULED_OPTS,
  TRIGGER_OPTS,
} from "./runtimeConfig.js"
import {
  aiProviderSecrets,
  CONNECTION_OAUTH_SECRETS,
  postmarkApiKey,
} from "./secrets.js"
import { getTeamAdminsAndOwners } from "./teams.js"
import type { LogEventParams, WorkspaceNodeScope } from "./types.js"
import { getWorkflowPreset } from "./workflowPresets.js"
import {
  computeNextRunMs,
  scheduleSchema,
  timeZoneSchema,
} from "./workflowSchedule.js"
import { resolveParticipation } from "./workspaceRoles.js"

/** Max scheduled workflows enqueued per dispatcher tick (fits one 300s run). */
const DISPATCH_BATCH = 200
/** Truncated agent reply stored on a run for the history view. */
const REPLY_PREVIEW_MAX = 600
/** Max active (non-archived) workflows per team (workflows cap themselves). */
const MAX_ACTIVE_WORKFLOWS = 50

// ─── Schema ──────────────────────────────────────────────────────────────────

const updateModeSchema = z.enum(WORKFLOW_UPDATE_MODES)

const triggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("schedule"), schedule: scheduleSchema }),
  z.object({
    type: z.literal("event"),
    scope: z.enum(NODE_SCOPES),
    // Coalesce a burst of edits: enqueue at most one run per window.
    debounceMinutes: z.number().int().min(0).max(1440).optional(),
  }),
  z.object({ type: z.literal("manual") }),
])
type WorkflowTrigger = z.infer<typeof triggerSchema>

const nodeRefSchema = z.object({
  scope: z.enum(NODE_SCOPES),
  nodeId: z.string().min(1),
})

const workflowDraftSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  /** Seed for the workflow's generative avatar; falls back to `name`. */
  avatarSeed: z.string().max(40).optional(),
  /** The team agent this workflow runs AS (must be a team member). */
  agentId: z.string().min(1),
  workspaceId: z.string().min(1),
  /** Tree the workflow may edit; null = the workspace's `write` tree. */
  targetScope: z.enum(NODE_SCOPES).nullish(),
  /** The procedure the agent follows each run. */
  instructions: z.string().min(1).max(8000),
  /** Optional supplementary instructions appended to `instructions`. */
  additionalPrompt: z.string().max(2000).optional(),
  trigger: triggerSchema,
  /** Optional workspace nodes to ground every run. */
  contextNodes: z.array(nodeRefSchema).max(10).optional(),
  /** `require_review` (default) stages edits for approval; `automatic` applies. */
  updateMode: updateModeSchema.optional(),
  enabled: z.boolean().optional(),
  /**
   * Who a run is for. `shared` (default): one run, no personal account,
   * shared result. `personal`: one run per opted-in member, with that
   * member's own connected accounts, into their own private session. See
   * the audience block in connectionsCore.ts.
   */
  audience: z.enum(WORKFLOW_AUDIENCES).optional(),
})
type WorkflowDraft = z.infer<typeof workflowDraftSchema>

/** Update accepts the same shape, minus the immutable agent/workspace binding. */
const workflowUpdateSchema = workflowDraftSchema
  .omit({ agentId: true, workspaceId: true })
  .partial()

interface WorkflowDoc {
  connectionProvider?: ConnectionProvider
  // Denormalized so collection-group reads/queries (the team-wide client list,
  // the slot count, the scheduler) recover the team without path-walking the
  // now-nested `teams/{t}/workspaces/{w}/workflows` location.
  teamId: string
  name: string
  description: string
  avatarSeed: string
  /**
   * Provenance: the catalog preset key for a materialized preset, or null for a
   * hand-authored custom workflow. The custom-workflows gate keys off
   * `!presetKey`.
   */
  presetKey: string | null
  agentId: string
  workspaceId: string
  targetScope: WorkspaceNodeScope | null
  instructions: string
  additionalPrompt: string
  trigger: WorkflowTrigger
  contextNodes: { scope: WorkspaceNodeScope; nodeId: string }[]
  updateMode: "automatic" | "require_review"
  enabled: boolean
  archivedAt: Timestamp | null
  audience: WorkflowAudience
  /** Bumped when the prompt changes; pauses every opt-in until re-approved. */
  consentRev: number
}

async function workflowConnectionActive(
  teamId: string,
  wf: Pick<WorkflowDoc, "connectionProvider" | "presetKey">
): Promise<boolean> {
  if (!wf.connectionProvider) return true
  if (
    !wf.presetKey ||
    getConnectionResourceProvider("workflow", wf.presetKey) !==
      wf.connectionProvider
  )
    return false
  const snap = await db
    .doc(`teams/${teamId}/connections/${wf.connectionProvider}`)
    .get()
  return snap.exists && snap.data()?.status !== "disabled"
}

async function assertWorkflowConnectionActive(
  teamId: string,
  wf: Pick<WorkflowDoc, "connectionProvider" | "presetKey">
): Promise<void> {
  if (!(await workflowConnectionActive(teamId, wf))) {
    throw new HttpsError(
      "failed-precondition",
      "The owning connection is disabled, removed, or no longer provides this workflow."
    )
  }
}

type RunStatus = WorkflowRunStatus

// ─── Paths + auth helpers ─────────────────────────────────────────────────────

// Workflows + run history persist under each workspace (sibling collections).
// `integrationsPath` is retained for AGENT lookups only — a workflow runs AS a
// team agent, and agents live in the agent+tool integrations collection.
const workflowsPath = (teamId: string, workspaceId: string) =>
  `teams/${teamId}/workspaces/${workspaceId}/workflows`
const workflowRunsPath = (teamId: string, workspaceId: string) =>
  `teams/${teamId}/workspaces/${workspaceId}/workflowRuns`
const integrationsPath = (teamId: string) => `teams/${teamId}/integrations`
/**
 * Team-level "availability" gate for predefined presets (the Integrations
 * surface). Workspace-agnostic: records WHICH presets the team offers,
 * separately from per-workspace deployment (a `presetKey != null` workflow
 * doc). The doc id is the presetKey. See `setTeamWorkflowAvailability`.
 */
const availableWorkflowsPath = (teamId: string) =>
  `teams/${teamId}/availableWorkflows`

/** Owner/admin gate (shared role logic — see authGuards.ts + shared/permissions). */
const assertAdminRole = (teamId: string, uid: string) =>
  assertTeamAdminRole(
    teamId,
    uid,
    "Only team owners and admins can manage workflows."
  )

const subscribersOf = (ref: FirebaseFirestore.DocumentReference) =>
  ref.collection("subscribers")

async function loadSubscribers(
  ref: FirebaseFirestore.DocumentReference
): Promise<WorkflowSubscriber[]> {
  const snap = await subscribersOf(ref).get()
  return snap.docs.map((d) => ({
    ...(d.data() as WorkflowSubscriber),
    uid: d.id,
  }))
}

async function loadSubscriber(
  ref: FirebaseFirestore.DocumentReference,
  uid: string
): Promise<WorkflowSubscriber | null> {
  const snap = await subscribersOf(ref).doc(uid).get()
  return snap.exists ? { ...(snap.data() as WorkflowSubscriber), uid } : null
}

/**
 * What a run of this agent can reach right now: its stored spec (null for an
 * uncustomized built-in, whose persona only changes with a deploy) and the
 * team's enabled connected-app tools — those have no per-agent gate, so
 * installing an app widens every agent.
 * ponytail: covers the workflow's own agent only; a Default-agent run may
 * hand off to a specialist whose edits aren't fingerprinted. Add the roster
 * here if that matters.
 */
async function liveFingerprint(
  teamId: string,
  agentId: string
): Promise<WorkflowFingerprint> {
  const [agentSnap, toolsSnap] = await Promise.all([
    db.doc(`${integrationsPath(teamId)}/${agentId}`).get(),
    db.collection(integrationsPath(teamId)).where("type", "==", "tool").get(),
  ])
  return buildWorkflowFingerprint(
    agentSnap.data()?.spec ?? null,
    toolsSnap.docs
      .map((d) => d.data())
      .filter(
        (t) =>
          t.enabled !== false &&
          !t.archivedAt &&
          typeof t.sourceKey === "string" &&
          !!getConnectionResourceProvider("tool", t.sourceKey)
      )
      .map((t) => t.sourceKey as string)
  )
}

/**
 * A per-member workflow fans out to one run per opted-in member, so it may
 * not fire on every content edit; and a connection-provided workflow reads a
 * personal account, so it may not be shared.
 */
function assertAudienceAllowed(
  audience: WorkflowAudience,
  trigger: WorkflowTrigger,
  connectionProvider: unknown
): void {
  if (audience === "personal" && trigger.type === "event") {
    throw new HttpsError(
      "failed-precondition",
      "A workflow that runs for each member can't be triggered by content changes. Use a schedule or run it manually."
    )
  }
  if (audience === "shared" && connectionProvider) {
    throw new HttpsError(
      "failed-precondition",
      "This workflow reads a connected app, so it must run for each member."
    )
  }
}

/**
 * Cap active (non-archived) workflows per team. Enforced on BOTH create paths
 * (custom + preset) so workflows can't grow unbounded, mirroring the agent/tool
 * caps in integrations.ts.
 */
async function assertWorkflowSlotAvailable(teamId: string): Promise<void> {
  // Workflows now live under each workspace; count them team-wide via a
  // collection group on the denormalized `teamId` (COLLECTION_GROUP index:
  // teamId,archivedAt).
  const snap = await db
    .collectionGroup("workflows")
    .where("teamId", "==", teamId)
    .where("archivedAt", "==", null)
    .count()
    .get()
  if (snap.data().count >= MAX_ACTIVE_WORKFLOWS) {
    throw new HttpsError(
      "failed-precondition",
      `Active workflow limit reached (${MAX_ACTIVE_WORKFLOWS}). ` +
        "Archive or delete one to free a slot."
    )
  }
}

/**
 * A workflow can only run as an agent that (a) exists + isn't archived and
 * (b) is a team member (so it has a role to act under). Validated at write
 * time so a workflow can't be saved that would fail every run.
 *
 * Built-in personas (`_`-prefixed) have no `agents/{id}` doc — they live in
 * the static registry — so their existence is validated against
 * `BUILT_IN_AGENTS_BY_ID` instead of Firestore. Membership is required for
 * BOTH kinds: a built-in must be explicitly added as a team member (just like
 * a custom agent) before a workflow can run as it. Mirrors `resolveActingRole`
 * in bot.ts, which gates the actual turn on the agent's membership role.
 */
async function assertAgentRunnable(
  teamId: string,
  agentId: string
): Promise<void> {
  const role = await getMembershipRoleOrNull(teamId, agentId)
  if (isBuiltInAgentId(agentId)) {
    if (!BUILT_IN_AGENTS_BY_ID[agentId]) {
      throw new HttpsError(
        "failed-precondition",
        "Choose an existing, non-archived team agent for this workflow."
      )
    }
  } else {
    const agentSnap = await db
      .doc(`${integrationsPath(teamId)}/${agentId}`)
      .get()
    if (!agentSnap.exists || agentSnap.data()?.archivedAt) {
      throw new HttpsError(
        "failed-precondition",
        "Choose an existing, non-archived team agent for this workflow."
      )
    }
  }
  if (!role) {
    throw new HttpsError(
      "failed-precondition",
      "That agent isn't a team member yet. Add it as a team member (with " +
        "edit rights) before using it in a workflow."
    )
  }
}

/** Message shown when the team-wide custom-workflows gate blocks an action. */
const CUSTOM_WORKFLOWS_OFF =
  "Custom workflows are turned off for this team. An admin can re-enable " +
  "them in Settings → Workflows."

/**
 * Team-wide "custom workflows" gate — mirrors the `customAgents` usage gate in
 * bot.ts. CUSTOM workflows (`presetKey == null`) are blocked from being created
 * or run when off; PREDEFINED workflows (`presetKey != null`) are unaffected,
 * just as built-in personas differ from the custom-agents feature flag.
 */
async function customWorkflowsEnabled(teamId: string): Promise<boolean> {
  const cfg = await loadTeamAgentConfig(teamId)
  return cfg.tools.customWorkflows !== false
}

// ─── Scheduling math ──────────────────────────────────────────────────────────

/**
 * The `nextRunAt` a workflow doc should carry: a Timestamp when it's an
 * enabled schedule, otherwise `FieldValue.delete()` so event/manual (and
 * disabled) workflows are absent from the dispatcher's `nextRunAt` query.
 */
function nextRunAtField(
  enabled: boolean,
  trigger: WorkflowTrigger,
  nowMs: number
): Timestamp | FieldValue {
  if (enabled && trigger.type === "schedule") {
    return Timestamp.fromMillis(computeNextRunMs(trigger.schedule, nowMs))
  }
  return FieldValue.delete()
}

// ─── Run queue ────────────────────────────────────────────────────────────────

/**
 * The single instruction the agent runs: instructions + the optional
 * supplementary prompt. Snapshotted on each run so it is self-contained;
 * also what a review compares against to spot a since-edited workflow.
 */
const composePrompt = (
  wf: Pick<WorkflowDoc, "instructions" | "additionalPrompt">
): string =>
  wf.additionalPrompt
    ? `${wf.instructions}\n\n${wf.additionalPrompt}`
    : wf.instructions

/**
 * Create a `queued` run doc — the durable hand-off to the worker. Captures the
 * prompt/agent/workspace/context so the run is self-contained even if the
 * source workflow changes or is deleted before the worker picks it up.
 */
async function enqueueWorkflowRun(params: {
  teamId: string
  workflowId: string
  workflow: Pick<
    WorkflowDoc,
    | "agentId"
    | "workspaceId"
    | "instructions"
    | "additionalPrompt"
    | "contextNodes"
    | "updateMode"
    | "targetScope"
    | "presetKey"
  >
  /** Structured `triggeredBy` (schedule | event | manual) snapshotted on the run. */
  triggeredBy: Record<string, unknown>
  triggerEventId?: string | null
  /**
   * The node whose edit fired an `event` trigger. Captured into the run's
   * `contextNodes` so the agent is grounded in the exact content that changed
   * (schedule/manual runs pass none — they have no triggering node).
   */
  triggerNode?: { scope: WorkspaceNodeScope; nodeId: string } | null
  /** Per-member run: the opted-in member this run is for. */
  forUid?: string
  /**
   * Deterministic doc id (`workflowRunId`) for triggers that can be retried,
   * so a redelivered tick or event re-creates the same run instead of a
   * duplicate. Omitted for manual runs (a click is never retried).
   */
  runId?: string
}): Promise<string> {
  const wf = params.workflow
  const runs = db.collection(workflowRunsPath(params.teamId, wf.workspaceId))
  const runRef = params.runId ? runs.doc(params.runId) : runs.doc()
  const prompt = composePrompt(wf)
  // Ground the run in the node that triggered it. An event run otherwise
  // carries NO pointer to the changed node — the agent gets only the static
  // instructions and can't tell which document to act on (it asks the caller
  // to "attach the file"). Prepend the trigger node so the cap never drops it,
  // dedupe it against the workflow's configured context nodes, and clamp to
  // CONTEXT_NODE_MAX.
  const configuredNodes = wf.contextNodes ?? []
  const trig = params.triggerNode
  const contextNodes = trig
    ? [
        trig,
        ...configuredNodes.filter(
          (n) => !(n.scope === trig.scope && n.nodeId === trig.nodeId)
        ),
      ].slice(0, CONTEXT_NODE_MAX)
    : configuredNodes
  const data = {
    workflowId: params.workflowId,
    agentId: wf.agentId,
    workspaceId: wf.workspaceId,
    presetKey: wf.presetKey ?? null,
    prompt,
    contextNodes,
    targetScope: wf.targetScope ?? null,
    updateMode: wf.updateMode ?? "require_review",
    triggeredBy: params.triggeredBy,
    triggerEventId: params.triggerEventId ?? null,
    forUid: params.forUid ?? null,
    status: "queued" satisfies RunStatus,
    changes: [],
    usage: null,
    queuedAt: FieldValue.serverTimestamp(),
  }
  if (!params.runId) {
    await runRef.set(data)
    return runRef.id
  }
  // `create` fails when a previous attempt already queued this run (gRPC
  // ALREADY_EXISTS = 6) — exactly the duplicate being prevented.
  await runRef.create(data).catch((err: { code?: unknown }) => {
    if (err.code !== 6) throw err
  })
  return runRef.id
}

/**
 * Enqueue a trigger's runs for the workflow's audience: one run for a shared
 * workflow, one per opted-in member for a personal one (possibly none).
 * `occurrence` (the scheduled tick or trigger event id) makes every run id
 * deterministic, so a retry after a partial fan-out is idempotent.
 */
async function enqueueRunsForAudience(
  ref: FirebaseFirestore.DocumentReference,
  params: Omit<
    Parameters<typeof enqueueWorkflowRun>[0],
    "workflow" | "forUid" | "runId"
  > & { occurrence: string | number },
  workflow: WorkflowDoc
): Promise<void> {
  const { occurrence, ...run } = params
  const wf = workflow
  if (wf.audience !== "personal") {
    await enqueueWorkflowRun({
      ...run,
      workflow: wf,
      runId: workflowRunId(run.workflowId, occurrence),
    })
    return
  }
  // Fan-out is bounded by MAX_WORKFLOW_SUBSCRIBERS (enforced at opt-in).
  await Promise.all(
    runRecipients(wf, await loadSubscribers(ref)).map((forUid) =>
      enqueueWorkflowRun({
        ...run,
        workflow: wf,
        forUid,
        runId: workflowRunId(run.workflowId, occurrence, forUid),
      })
    )
  )
}

// ─── CRUD callables (admin-gated) ─────────────────────────────────────────────

function buildWorkflowDocData(
  teamId: string,
  draft: WorkflowDraft,
  uid: string,
  nowMs: number,
  presetKey: string | null = null
) {
  const enabled = draft.enabled ?? true
  return {
    // Denormalized for collection-group reads (see WorkflowDoc.teamId).
    teamId,
    // Provenance: a non-null presetKey marks a materialized catalog preset;
    // null is a hand-authored custom workflow.
    presetKey,
    name: draft.name,
    description: draft.description ?? "",
    avatarSeed: draft.avatarSeed ?? "",
    agentId: draft.agentId,
    workspaceId: draft.workspaceId,
    targetScope: draft.targetScope ?? null,
    instructions: draft.instructions,
    additionalPrompt: draft.additionalPrompt ?? "",
    trigger: draft.trigger,
    contextNodes: draft.contextNodes ?? [],
    updateMode: draft.updateMode ?? "require_review",
    enabled,
    archivedAt: null,
    audience: draft.audience ?? "shared",
    consentRev: 0,
    createdByUid: uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    // Only enabled schedules carry a nextRunAt (drives the dispatcher).
    ...(enabled && draft.trigger.type === "schedule"
      ? { nextRunAt: nextRunAtField(true, draft.trigger, nowMs) }
      : {}),
  }
}

export const createTeamWorkflow = onCall<{ teamId: string; draft: unknown }>(
  { ...CALLABLE_OPTS, enforceAppCheck: true },
  async (request) => {
    const auth = requireVerifiedAuth(request.auth)
    const { teamId, draft } = request.data ?? {}
    if (typeof teamId !== "string" || !teamId) {
      throw new HttpsError("invalid-argument", "teamId is required.")
    }
    const role = await assertAdminRole(teamId, auth.uid)
    // CRUD gate: creating a workflow here is always a CUSTOM one (predefined
    // come from enableTeamWorkflowPreset), so block when the team-wide toggle
    // is off — defense in depth behind the client's disabled "New workflow".
    if (!(await customWorkflowsEnabled(teamId))) {
      throw new HttpsError("failed-precondition", CUSTOM_WORKFLOWS_OFF)
    }

    const parsed = workflowDraftSchema.safeParse(draft ?? {})
    if (!parsed.success) {
      throw new HttpsError(
        "invalid-argument",
        `Invalid workflow: ${parsed.error.message}`
      )
    }
    assertAudienceAllowed(
      parsed.data.audience ?? "shared",
      parsed.data.trigger,
      null
    )
    await assertAgentRunnable(teamId, parsed.data.agentId)
    await assertWorkflowSlotAvailable(teamId)

    const ref = db
      .collection(workflowsPath(teamId, parsed.data.workspaceId))
      .doc()
    await ref.set(
      buildWorkflowDocData(teamId, parsed.data, auth.uid, Date.now())
    )
    await logEvent({
      teamId,
      workspaceId: parsed.data.workspaceId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "workflow.create",
      resource: {
        type: "workflow",
        id: ref.id,
        parentId: parsed.data.workspaceId,
      },
      context: buildContext(request),
      changes: {
        fields: ["name", "agentId", "trigger", "audience"],
        after: {
          name: parsed.data.name,
          agentId: parsed.data.agentId,
          trigger: parsed.data.trigger.type,
          audience: parsed.data.audience ?? "shared",
        },
      },
    })
    return { workflowId: ref.id }
  }
)

export const updateTeamWorkflow = onCall<{
  teamId: string
  workspaceId: string
  workflowId: string
  patch: unknown
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, workflowId, patch } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof workflowId !== "string" || !workflowId) {
    throw new HttpsError("invalid-argument", "workflowId is required.")
  }
  const role = await assertAdminRole(teamId, auth.uid)

  const parsed = workflowUpdateSchema.safeParse(patch ?? {})
  if (!parsed.success) {
    throw new HttpsError(
      "invalid-argument",
      `Invalid workflow patch: ${parsed.error.message}`
    )
  }
  const ref = db.doc(`${workflowsPath(teamId, workspaceId)}/${workflowId}`)
  const snap = await ref.get()
  if (!snap.exists) {
    throw new HttpsError("not-found", "Workflow not found.")
  }
  const current = snap.data() as WorkflowDoc

  await assertWorkflowConnectionActive(teamId, current)

  // Resolve the post-update enabled + trigger so nextRunAt stays consistent.
  const nextEnabled = parsed.data.enabled ?? current.enabled
  const nextTrigger = parsed.data.trigger ?? current.trigger

  const prevAudience = current.audience
  const nextAudience = parsed.data.audience ?? prevAudience
  const audienceChanged = nextAudience !== prevAudience
  assertAudienceAllowed(nextAudience, nextTrigger, current.connectionProvider)
  // What a member consented to is what the agent is told to do. The client
  // sends the whole form on every save, so compare values, not presence.
  const promptChanged =
    (parsed.data.instructions !== undefined &&
      parsed.data.instructions !== current.instructions) ||
    (parsed.data.additionalPrompt !== undefined &&
      parsed.data.additionalPrompt !== (current.additionalPrompt ?? "")) ||
    (parsed.data.contextNodes !== undefined &&
      JSON.stringify(parsed.data.contextNodes) !==
        JSON.stringify(current.contextNodes ?? []))
  const consentRev = current.consentRev + (promptChanged ? 1 : 0)
  // Restarting an "every N hours" timer on each save would push the next run
  // back a full interval, so only a changed schedule or switch does.
  const timerChanged =
    nextEnabled !== current.enabled ||
    !isDeepStrictEqual(nextTrigger, current.trigger)
  // Members this edit is about to pause (prompt change) or drop (audience
  // switch) — read before the write so they can be told.
  const active =
    prevAudience === "personal" && (promptChanged || audienceChanged)
      ? runRecipients(current, await loadSubscribers(ref))
      : []

  await ref.update({
    ...parsed.data,
    consentRev,
    updatedAt: FieldValue.serverTimestamp(),
    ...(timerChanged
      ? { nextRunAt: nextRunAtField(nextEnabled, nextTrigger, Date.now()) }
      : {}),
  })
  if (audienceChanged && prevAudience === "personal") {
    // Switching audience drops every opt-in (flipping back must not
    // resurrect old consent).
    await db.recursiveDelete(subscribersOf(ref))
  } else if (promptChanged && active.includes(auth.uid)) {
    // The editor approved what they just wrote; everyone else re-approves.
    await subscribersOf(ref).doc(auth.uid).update({ approvedRev: consentRev })
  }
  await notifyOptInChange({
    teamId,
    workflowId,
    workflowName: parsed.data.name ?? current.name,
    uids: active.filter((uid) => uid !== auth.uid),
    message: audienceChanged
      ? "This workflow no longer runs for each member, so it stopped running for you."
      : "The instructions changed. Turn on Run for me again to keep it running for you.",
  })
  // Changed-field NAMES for everything (instructions/prompts are long text —
  // values would bloat the log); before/after VALUES only for `audience`,
  // the consent edge whose exact transition matters.
  const changedFields = Object.keys(parsed.data)
  if (changedFields.length > 0) {
    await logEvent({
      teamId,
      workspaceId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "workflow.update",
      resource: { type: "workflow", id: workflowId, parentId: workspaceId },
      context: buildContext(request),
      changes: {
        fields: changedFields,
        ...(audienceChanged
          ? {
              before: { audience: prevAudience },
              after: { audience: nextAudience },
            }
          : {}),
      },
    })
  }
  return { ok: true }
})

export const setTeamWorkflowEnabled = onCall<{
  teamId: string
  workspaceId: string
  workflowId: string
  enabled: boolean
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, workflowId, enabled } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof workflowId !== "string" || !workflowId) {
    throw new HttpsError("invalid-argument", "workflowId is required.")
  }
  if (typeof enabled !== "boolean") {
    throw new HttpsError("invalid-argument", "enabled must be a boolean.")
  }
  const role = await assertAdminRole(teamId, auth.uid)

  const ref = db.doc(`${workflowsPath(teamId, workspaceId)}/${workflowId}`)
  const snap = await ref.get()
  if (!snap.exists) {
    throw new HttpsError("not-found", "Workflow not found.")
  }
  const current = snap.data() as WorkflowDoc
  if (enabled) await assertWorkflowConnectionActive(teamId, current)
  await ref.update({
    enabled,
    updatedAt: FieldValue.serverTimestamp(),
    ...(enabled !== current.enabled
      ? { nextRunAt: nextRunAtField(enabled, current.trigger, Date.now()) }
      : {}),
  })
  await logEvent({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: enabled ? "workflow.enable" : "workflow.disable",
    resource: { type: "workflow", id: workflowId, parentId: workspaceId },
    context: buildContext(request),
    changes: {
      fields: ["enabled"],
      before: { enabled: current.enabled },
      after: { enabled },
    },
  })
  return { ok: true }
})

export const archiveTeamWorkflow = onCall<{
  teamId: string
  workspaceId: string
  workflowId: string
  archived: boolean
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, workflowId, archived } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof workflowId !== "string" || !workflowId) {
    throw new HttpsError("invalid-argument", "workflowId is required.")
  }
  const role = await assertAdminRole(teamId, auth.uid)

  const ref = db.doc(`${workflowsPath(teamId, workspaceId)}/${workflowId}`)
  // Archiving also disables (and drops nextRunAt) so an archived workflow
  // never fires.
  await ref.update({
    archivedAt: archived ? FieldValue.serverTimestamp() : null,
    enabled: false,
    updatedAt: FieldValue.serverTimestamp(),
    nextRunAt: FieldValue.delete(),
  })
  await logEvent({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: archived ? "workflow.archive" : "workflow.unarchive",
    resource: { type: "workflow", id: workflowId, parentId: workspaceId },
    context: buildContext(request),
    // Both directions force enabled=false (an unarchived workflow must be
    // deliberately re-enabled), so `enabled` is part of the change either way.
    changes: { fields: ["archivedAt", "enabled"], after: { enabled: false } },
  })
  return { ok: true }
})

export const deleteTeamWorkflow = onCall<{
  teamId: string
  workspaceId: string
  workflowId: string
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, workflowId } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof workflowId !== "string" || !workflowId) {
    throw new HttpsError("invalid-argument", "workflowId is required.")
  }
  const role = await assertAdminRole(teamId, auth.uid)
  // Read-before-delete so the trail preserves WHAT was destroyed (the log
  // row becomes the only remaining record); deleting an already-gone doc
  // stays an idempotent no-op worth no entry.
  const ref = db.doc(`${workflowsPath(teamId, workspaceId)}/${workflowId}`)
  const snap = await ref.get()
  // Recursive: the opt-ins subcollection goes with the workflow.
  await db.recursiveDelete(ref)
  if (snap.exists) {
    const data = snap.data() as WorkflowDoc
    await logEvent({
      teamId,
      workspaceId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "workflow.delete",
      resource: { type: "workflow", id: workflowId, parentId: workspaceId },
      context: buildContext(request),
      changes: {
        fields: ["name", "presetKey"],
        before: { name: data.name ?? null, presetKey: data.presetKey ?? null },
      },
    })
  }
  return { ok: true }
})

/**
 * Fire a workflow by hand (also the easiest way to test the engine).
 * Deliberately NOT audit-logged: a manual trigger is an execution, not a
 * lifecycle change, and the run doc it enqueues already records
 * `triggeredBy: { type: "manual", uid }` — the Runs table is the execution
 * trail.
 */
export const runTeamWorkflowNow = onCall<{
  teamId: string
  workspaceId: string
  workflowId: string
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, workflowId } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof workflowId !== "string" || !workflowId) {
    throw new HttpsError("invalid-argument", "workflowId is required.")
  }
  // Membership first, so a non-member learns nothing about the workflow.
  const memberRole = await getMembershipRoleOrNull(teamId, auth.uid)
  if (!memberRole) {
    throw new HttpsError("permission-denied", "You are not a team member.")
  }

  const ref = db.doc(`${workflowsPath(teamId, workspaceId)}/${workflowId}`)
  const snap = await ref.get()
  if (!snap.exists) {
    throw new HttpsError("not-found", "Workflow not found.")
  }
  const wf = snap.data() as WorkflowDoc
  // A per-member workflow runs for the CALLER only — any member who opted in
  // may fire their own run. A shared one stays an admin action.
  const forUid = wf.audience === "personal" ? auth.uid : undefined
  const mine = forUid ? await loadSubscriber(ref, forUid) : null
  if (forUid && !runRecipients(wf, mine ? [mine] : []).includes(forUid)) {
    throw new HttpsError(
      "failed-precondition",
      "Turn on Run for me for this workflow first."
    )
  }
  const role = forUid ? memberRole : await assertAdminRole(teamId, auth.uid)
  await assertWorkflowConnectionActive(teamId, wf)
  if (wf.connectionProvider) {
    await assertConnectionAvailable(teamId, wf.connectionProvider, forUid)
  }
  if (wf.archivedAt) {
    throw new HttpsError("failed-precondition", "This workflow is archived.")
  }
  // Usage gate: a custom workflow can't be run when the team toggle is off.
  if (!wf.presetKey && !(await customWorkflowsEnabled(teamId))) {
    throw new HttpsError("failed-precondition", CUSTOM_WORKFLOWS_OFF)
  }
  const runId = await enqueueWorkflowRun({
    teamId,
    workflowId,
    workflow: wf,
    triggeredBy: { type: "manual", uid: auth.uid },
    forUid,
  })

  // The human decision behind an otherwise autonomous run. Every other
  // workflow callable audits, and the run itself is attributed to the AGENT —
  // without this entry there is nothing recording which admin fired it
  // off-schedule.
  await logEvent({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: "workflow.run.start",
    resource: { type: "workflow", id: runId, parentId: workflowId },
    context: buildContext(request),
    changes: {
      fields: ["trigger"],
      after: { trigger: "manual", workflowName: wf.name ?? null },
    },
  })

  return { runId }
})

/**
 * Opt the CALLER in or out of a per-member workflow ("Run for me"), or flip
 * their "Notify me" preference. Self-only by construction — there is no uid
 * parameter, so nobody can enrol anyone else — and pinned to what the member
 * can see right now: the current `consentRev` and the agent/tool
 * fingerprint. A later change to either pauses the opt-in until the member
 * calls this again.
 */
export const setTeamWorkflowSubscription = onCall<{
  teamId: string
  workspaceId: string
  workflowId: string
  subscribed?: boolean
  notify?: boolean
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, workflowId, subscribed, notify } =
    request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof workflowId !== "string" || !workflowId) {
    throw new HttpsError("invalid-argument", "workflowId is required.")
  }
  if (typeof subscribed !== "boolean" && typeof notify !== "boolean") {
    throw new HttpsError(
      "invalid-argument",
      "subscribed or notify must be a boolean."
    )
  }
  const [role, participation] = await Promise.all([
    getMembershipRoleOrNull(teamId, auth.uid),
    resolveParticipation(teamId, workspaceId, auth.uid),
  ])
  if (!role || participation.excluded) {
    throw new HttpsError(
      "permission-denied",
      "You are not a member of this workspace."
    )
  }

  const ref = db.doc(`${workflowsPath(teamId, workspaceId)}/${workflowId}`)
  const snap = await ref.get()
  if (!snap.exists) {
    throw new HttpsError("not-found", "Workflow not found.")
  }
  const wf = snap.data() as WorkflowDoc
  const audience = {
    personal: wf.audience === "personal",
    consentRev: wf.consentRev,
  }
  const subRef = subscribersOf(ref).doc(auth.uid)
  // Opting out deletes the opt-in, so its "Notify me" choice waits here.
  const preferencesRef = db.doc(
    `teams/${teamId}/memberships/${auth.uid}/settings/preferences`
  )
  const [existing, preferences] = await db.getAll(subRef, preferencesRef)
  const savedNotify = preferences.get(
    new FieldPath("workflowNotify", workflowId)
  ) as boolean | undefined

  // "Notify me" alone: a preference on an existing opt-in, never a
  // (re-)approval — so it can't quietly renew a paused opt-in.
  if (typeof subscribed !== "boolean") {
    if (!existing.exists) {
      throw new HttpsError(
        "failed-precondition",
        "Turn on Run for me for this workflow first."
      )
    }
    await subRef.update({ notify })
    return { ok: true }
  }

  if (subscribed) {
    // Opting OUT is always allowed — revocation must never be harder than
    // the grant — so every gate below applies to opting in only.
    if (!audience.personal || wf.archivedAt) {
      throw new HttpsError(
        "failed-precondition",
        "This workflow doesn't run for individual members."
      )
    }
    // Each opt-in is a run on the team's budget: full members only.
    const effective = effectiveRole(role, participation.role)
    if (!effective || !RoleGroups.MEMBERS.some((r) => r === effective)) {
      throw new HttpsError(
        "permission-denied",
        "Guests can't turn on Run for me. Ask a team admin for member access."
      )
    }
    // ponytail: count-then-write, so two simultaneous opt-ins can land one
    // over the cap; make it a transaction if the cap must be exact.
    if (!existing.exists) {
      const count = await subscribersOf(ref).count().get()
      if (count.data().count >= MAX_WORKFLOW_SUBSCRIBERS) {
        throw new HttpsError(
          "failed-precondition",
          `This workflow already runs for the maximum of ${MAX_WORKFLOW_SUBSCRIBERS} members.`
        )
      }
    }
    await subRef.set(
      {
        uid: auth.uid,
        teamId,
        approvedRev: audience.consentRev,
        fingerprint: await liveFingerprint(teamId, wf.agentId),
        paused: null,
        failures: 0,
        notify:
          typeof notify === "boolean"
            ? notify
            : (existing.data()?.notify ?? savedNotify ?? true),
        subscribedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
  } else {
    const batch = db.batch()
    batch.delete(subRef)
    if (existing.exists) {
      batch.set(
        preferencesRef,
        { workflowNotify: { [workflowId]: existing.data()?.notify ?? true } },
        { merge: true }
      )
    }
    await batch.commit()
  }
  await logEvent({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: subscribed ? "workflow.subscribe" : "workflow.unsubscribe",
    resource: { type: "workflow", id: workflowId, parentId: workspaceId },
    context: buildContext(request),
    changes: {
      fields: ["subscribers"],
      after: { consentRev: subscribed ? audience.consentRev : null },
    },
  })
  return { ok: true }
})

/**
 * Approve (apply the staged changeset) or reject (discard) a `require_review`
 * run. Admin-gated — the approving admin's role is the authority for the
 * writes, which stay attributed to the workflow's agent. Only an
 * `awaiting_review` run can be decided.
 */
export const reviewTeamWorkflowRun = onCall<{
  teamId: string
  workspaceId: string
  runId: string
  decision: "approve" | "reject"
  /** Approve even though the workflow's instructions changed since the run. */
  acknowledgeStale?: boolean
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, runId, decision, acknowledgeStale } =
    request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof runId !== "string" || !runId) {
    throw new HttpsError("invalid-argument", "runId is required.")
  }
  if (decision !== "approve" && decision !== "reject") {
    throw new HttpsError(
      "invalid-argument",
      "decision must be 'approve' or 'reject'."
    )
  }
  const role = await assertAdminRole(teamId, auth.uid)

  const runRef = db.doc(`${workflowRunsPath(teamId, workspaceId)}/${runId}`)
  const runSnap = await runRef.get()
  if (!runSnap.exists) throw new HttpsError("not-found", "Run not found.")
  const run = runSnap.data() as {
    status?: string
    agentId?: string
    workspaceId?: string
    workflowId?: string
    prompt?: string
  }
  if (run.status !== "awaiting_review") {
    throw new HttpsError(
      "failed-precondition",
      "This run isn't awaiting review."
    )
  }

  // Audit shape shared by both decisions: resource id is the RUN, parented
  // to its workflow when the doc carries the reference.
  const reviewAudit = (
    after: RunStatus,
    extra: Record<string, unknown> = {}
  ): LogEventParams => ({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: "workflow.run.review",
    resource: {
      type: "workflow",
      id: runId,
      ...(run.workflowId ? { parentId: run.workflowId } : {}),
    },
    context: buildContext(request),
    changes: {
      fields: ["status"],
      before: { status: "awaiting_review" },
      after: { status: after, ...extra },
    },
  })

  if (decision === "reject") {
    // Transactional compare-and-set: only the caller that observes
    // `awaiting_review` *inside* the transaction wins, so a double-reject (or
    // an approve racing a reject) can't both fire.
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(runRef)
      if (!snap.exists) throw new HttpsError("not-found", "Run not found.")
      if ((snap.data() as { status?: string }).status !== "awaiting_review") {
        throw new HttpsError(
          "failed-precondition",
          "This run isn't awaiting review."
        )
      }
      tx.update(runRef, {
        status: "cancelled" satisfies RunStatus,
        reviewedByUid: auth.uid,
        reviewedAt: FieldValue.serverTimestamp(),
        finishedAt: FieldValue.serverTimestamp(),
      })
      // Atomic with the compare-and-set, so only the WINNING rejection logs.
      await logEvent(reviewAudit("cancelled"), { transaction: tx })
    })
    return { ok: true, status: "cancelled" }
  }

  // The staged changes were produced under the instructions snapshotted on
  // the run. If the workflow has been edited since, the admin is approving
  // output of instructions that no longer exist — make that an explicit
  // choice (the client confirms, then resends with `acknowledgeStale`).
  const liveWf = run.workflowId
    ? await db
        .doc(`${workflowsPath(teamId, workspaceId)}/${run.workflowId}`)
        .get()
    : null
  const promptChanged =
    !!liveWf?.exists &&
    typeof run.prompt === "string" &&
    composePrompt(liveWf.data() as WorkflowDoc) !== run.prompt
  if (promptChanged && acknowledgeStale !== true) {
    throw new HttpsError(
      "failed-precondition",
      "This workflow's instructions changed after this run. Check the staged changes again before approving."
    )
  }

  // Approve — replay each staged proposal through the SAME commit core the
  // live tools use, so an approved edit is identical to an immediate one.
  const agentId = run.agentId ?? ""
  // Built-ins have no `agents/{id}` doc — resolve their display name from the
  // static registry; custom agents read it from their Firestore doc.
  const agentName = await resolveAgentName(teamId, agentId)
  const resolved: ResolvedNodeContext = {
    teamId,
    workspaceId,
    agentId,
    agentName,
    actorUid: auth.uid, // the approving admin's authority backs the write
  }

  // Replay is NOT idempotent on its own (a create makes a new node, an update
  // bumps the relay `seq`), so a double-approve — double-click, retried
  // callable, or two admins — would double-apply. Guard with the same once-only
  // lock the worker uses: of N concurrent calls only one runs the body; the
  // rest no-op. Each proposed change is additionally stamped `applied` as it
  // commits, so a retry after a mid-replay crash skips the already-committed
  // ones (the lock can expire on its stale-processing TTL; the stamp is the
  // durable per-change guard).
  const approveKey = makeEventIdempotencyKey(
    "reviewTeamWorkflowRun.approve",
    runId
  )
  let finalStatus: RunStatus | null = null
  const { executed } = await runIdempotentEvent(
    { key: approveKey },
    async () => {
      // Re-read inside the locked section: closes an approve-racing-reject
      // window where the run was cancelled between the precondition read above
      // and acquiring the lock.
      const fresh = await runRef.get()
      const runData = fresh.exists
        ? (fresh.data() as { status?: string; changes?: unknown[] })
        : null
      if (!runData || runData.status !== "awaiting_review") {
        return
      }

      const proposed = await runRef
        .collection("proposedChanges")
        .orderBy("index")
        .get()

      // The run doc carries a lightweight `changes` summary array, parallel to
      // the proposedChanges subcollection (same order + `index`). Stamp each
      // entry with its apply outcome so the timeline shows which change failed.
      const summaries: Record<string, unknown>[] = Array.isArray(
        runData.changes
      )
        ? (runData.changes as Record<string, unknown>[]).map((c) => ({ ...c }))
        : []
      const stampSummary = (
        idx: number | null,
        ok: boolean,
        applyError: string | null
      ) => {
        if (idx !== null && summaries[idx]) {
          summaries[idx] = { ...summaries[idx], applied: ok, applyError }
        }
      }

      let failures = 0
      let successes = 0
      for (const changeDoc of proposed.docs) {
        const change = changeDoc.data() as CapturedNodeChange & {
          applied?: boolean
          index?: number
        }
        const idx = typeof change.index === "number" ? change.index : null
        // Crash-retry idempotency: a change already committed by a prior
        // partial run is skipped, not re-applied.
        if (change.applied === true) {
          successes++
          stampSummary(idx, true, null)
          continue
        }
        const res = await applyProposedChange(resolved, change).catch(
          (error: unknown) => ({
            ok: false as const,
            message: (error as Error).message,
          })
        )
        if (res.ok) successes++
        else failures++
        const applyError = res.ok ? null : (res.message ?? "Unknown error")
        stampSummary(idx, res.ok, applyError)
        // Persist the outcome on the full-payload doc too (durable record;
        // also what the next retry reads to skip an already-applied change).
        await changeDoc.ref.set(
          {
            applied: res.ok,
            applyError,
            appliedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
      }

      const nextStatus: RunStatus =
        failures === 0
          ? "applied"
          : successes > 0
            ? "partially_applied"
            : "error"
      finalStatus = nextStatus

      await runRef.update({
        status: nextStatus,
        reviewedByUid: auth.uid,
        reviewedAt: FieldValue.serverTimestamp(),
        finishedAt: FieldValue.serverTimestamp(),
        ...(promptChanged ? { promptChangedSinceRun: true } : {}),
        ...(summaries.length > 0 ? { changes: summaries } : {}),
        error:
          failures > 0
            ? `${failures} of ${proposed.size} change(s) couldn't be applied — see each change for details.`
            : FieldValue.delete(),
      })
    }
  )

  if (!executed || finalStatus === null) {
    // Duplicate/concurrent decision — report the run's current status rather
    // than re-applying or throwing on a harmless double-submit. Not logged:
    // this call changed nothing, the winning call's entry is the record.
    const current = (await runRef.get()).data() as { status?: RunStatus }
    return { ok: true, status: current?.status ?? "applied" }
  }
  // Only the call that actually executed the replay logs the approval —
  // `after.status` records the real outcome (applied / partially_applied /
  // error), not just the intent.
  await logEvent(
    reviewAudit(finalStatus, promptChanged ? { promptChanged: true } : {})
  )
  return { ok: true, status: finalStatus }
})

/**
 * Permanently remove a run from history. Admin-gated. Uses `recursiveDelete` so
 * the run's `proposedChanges` subcollection (present on require_review runs) is
 * cleared alongside the run doc — a plain delete would orphan it. Deleting a run
 * is history cleanup only; it does not cancel an in-flight execution.
 */
export const deleteTeamWorkflowRun = onCall<{
  teamId: string
  workspaceId: string
  runId: string
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, workspaceId, runId } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof runId !== "string" || !runId) {
    throw new HttpsError("invalid-argument", "runId is required.")
  }
  const role = await assertAdminRole(teamId, auth.uid)

  const runRef = db.doc(`${workflowRunsPath(teamId, workspaceId)}/${runId}`)
  const snap = await runRef.get()
  if (!snap.exists) throw new HttpsError("not-found", "Run not found.")
  const run = snap.data() as { status?: string; workflowId?: string }
  await db.recursiveDelete(runRef)
  // History destruction — `before.status` preserves what state the deleted
  // run was in (an admin purging an `awaiting_review` run reads very
  // differently from clearing an old `applied` one).
  await logEvent({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: "workflow.run.delete",
    resource: {
      type: "workflow",
      id: runId,
      ...(run.workflowId ? { parentId: run.workflowId } : {}),
    },
    context: buildContext(request),
    changes: { fields: ["status"], before: { status: run.status ?? null } },
  })
  return { ok: true }
})

/**
 * Materialize a predefined catalog preset as a `presetKey != null` workflow —
 * validated + persisted through the exact same path as a custom workflow.
 */
export const enableTeamWorkflowPreset = onCall<{
  teamId: string
  presetKey: string
  workspaceId: string
  agentId: string
  /** The zone a scheduled preset's time is read in: the enabling admin's. */
  timeZone: string
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, presetKey, workspaceId, agentId } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new HttpsError("invalid-argument", "workspaceId is required.")
  }
  if (typeof agentId !== "string" || !agentId) {
    throw new HttpsError("invalid-argument", "agentId is required.")
  }
  const timeZone = timeZoneSchema.safeParse(request.data?.timeZone)
  if (!timeZone.success) {
    throw new HttpsError("invalid-argument", "timeZone is invalid.")
  }
  const role = await assertAdminRole(teamId, auth.uid)

  const preset =
    typeof presetKey === "string" ? getWorkflowPreset(presetKey) : undefined
  if (!preset) throw new HttpsError("invalid-argument", "Unknown preset.")
  const connectionProvider = getConnectionResourceProvider(
    "workflow",
    preset.key
  )
  if (connectionProvider) {
    await assertWorkflowConnectionActive(teamId, {
      connectionProvider,
      presetKey: preset.key,
    })
  }
  await assertAgentRunnable(teamId, agentId)

  const parsed = workflowDraftSchema.safeParse({
    name: preset.name,
    description: preset.description,
    avatarSeed: preset.avatarSeed,
    agentId,
    workspaceId,
    targetScope: preset.defaultTargetScope,
    instructions: preset.instructions,
    additionalPrompt: preset.additionalPrompt,
    trigger:
      preset.defaultTrigger.type === "schedule"
        ? {
            type: "schedule",
            schedule: {
              ...preset.defaultTrigger.schedule,
              timeZone: timeZone.data,
            },
          }
        : preset.defaultTrigger,
    updateMode: preset.defaultUpdateMode,
    enabled: true,
    // A connection-provided preset reads a personal account.
    audience:
      connectionProvider || ("audience" in preset && preset.audience)
        ? "personal"
        : "shared",
  })
  if (!parsed.success) {
    throw new HttpsError("internal", `Invalid preset: ${parsed.error.message}`)
  }
  const ref = connectionProvider
    ? db.doc(`${workflowsPath(teamId, workspaceId)}/connection__${preset.key}`)
    : db.collection(workflowsPath(teamId, workspaceId)).doc()
  if (connectionProvider) {
    await db.runTransaction(async (tx) => {
      const [existing, available, connection] = await tx.getAll(
        ref,
        db.doc(`${availableWorkflowsPath(teamId)}/${preset.key}`),
        db.doc(`teams/${teamId}/connections/${connectionProvider}`)
      )
      if (
        !available.exists ||
        available.data()?.connectionProvider !== connectionProvider ||
        !connection.exists ||
        connection.data()?.status === "disabled"
      ) {
        throw new HttpsError(
          "failed-precondition",
          "Install and enable the owning connection first."
        )
      }
      if (!existing.exists || existing.data()?.archivedAt) {
        const active = await tx.get(
          db
            .collectionGroup("workflows")
            .where("teamId", "==", teamId)
            .where("archivedAt", "==", null)
            .limit(MAX_ACTIVE_WORKFLOWS)
        )
        if (active.size >= MAX_ACTIVE_WORKFLOWS) {
          throw new HttpsError(
            "failed-precondition",
            `Active workflow limit reached (${MAX_ACTIVE_WORKFLOWS}).`
          )
        }
      }
      if (existing.exists) {
        if (
          existing.data()?.connectionProvider !== connectionProvider ||
          existing.data()?.presetKey !== preset.key
        ) {
          throw new HttpsError(
            "already-exists",
            "Workflow belongs to another source."
          )
        }
        const { enabled, trigger } = existing.data() as WorkflowDoc
        tx.update(ref, {
          archivedAt: null,
          enabled: true,
          updatedAt: FieldValue.serverTimestamp(),
          // Already running: leave its timer alone.
          ...(enabled
            ? {}
            : { nextRunAt: nextRunAtField(true, trigger, Date.now()) }),
        })
      } else {
        tx.set(ref, {
          ...buildWorkflowDocData(
            teamId,
            parsed.data,
            auth.uid,
            Date.now(),
            preset.key
          ),
          connectionProvider,
        })
      }
    })
  } else {
    await assertWorkflowSlotAvailable(teamId)
    await ref.set(
      buildWorkflowDocData(
        teamId,
        parsed.data,
        auth.uid,
        Date.now(),
        preset.key
      )
    )
  }
  // Same action as a custom create — one verb per outcome; `presetKey` in
  // the changes is the provenance that distinguishes a materialized preset.
  await logEvent({
    teamId,
    workspaceId,
    actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
    action: "workflow.create",
    resource: { type: "workflow", id: ref.id, parentId: workspaceId },
    context: buildContext(request),
    changes: {
      fields: ["name", "agentId", "presetKey"],
      after: { name: preset.name, agentId, presetKey: preset.key },
    },
  })
  return { workflowId: ref.id }
})

/**
 * Make a predefined preset available to the team (the Integrations toggle), or
 * remove it. Availability is the team tier of the two-tier model; per-workspace
 * deployment (enableTeamWorkflowPreset) is the workspace tier.
 *
 *   available=true  → upsert teams/{teamId}/availableWorkflows/{presetKey}
 *   available=false → delete it AND archive every live deployment of that
 *                     preset across the team, so an unavailable preset can't
 *                     keep firing in any workspace.
 *
 * NOTE: deployment is NOT gated on availability server-side — the client only
 * surfaces available presets to deploy, and treats a preset with any live
 * deployment as implicitly available (the grandfather union in
 * teamWorkflowsStore), so no backfill of this collection is needed.
 */
export const setTeamWorkflowAvailability = onCall<{
  teamId: string
  presetKey: string
  available: boolean
}>({ ...CALLABLE_OPTS, enforceAppCheck: true }, async (request) => {
  const auth = requireVerifiedAuth(request.auth)
  const { teamId, presetKey, available } = request.data ?? {}
  if (typeof teamId !== "string" || !teamId) {
    throw new HttpsError("invalid-argument", "teamId is required.")
  }
  if (typeof presetKey !== "string" || !presetKey) {
    throw new HttpsError("invalid-argument", "presetKey is required.")
  }
  if (typeof available !== "boolean") {
    throw new HttpsError("invalid-argument", "available must be a boolean.")
  }
  if (!getWorkflowPreset(presetKey)) {
    throw new HttpsError("invalid-argument", "Unknown preset.")
  }
  if (getConnectionResourceProvider("workflow", presetKey)) {
    throw new HttpsError(
      "failed-precondition",
      "Manage availability through the owning connection."
    )
  }
  const role = await assertAdminRole(teamId, auth.uid)

  // Team-tier availability — no workspaceId on the entry; the resource is
  // the preset key itself.
  const availabilityAudit = (after: Record<string, unknown>) =>
    logEvent({
      teamId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "workflow.availability.update",
      resource: { type: "workflow", id: presetKey, parentId: teamId },
      context: buildContext(request),
      changes: { fields: ["available"], after },
    })

  const ref = db.doc(`${availableWorkflowsPath(teamId)}/${presetKey}`)
  if (available) {
    await ref.set({
      presetKey,
      addedByUid: auth.uid,
      addedAt: FieldValue.serverTimestamp(),
    })
    await availabilityAudit({ available: true })
    return { ok: true, archived: 0 }
  }

  // Removing availability also archives every live deployment of this preset
  // across the team (all workspaces) so the scheduler + event triggers stop
  // firing it. Workflows live under each workspace now, so query team-wide via
  // the collection group on the denormalized `teamId`; presetKey + archivedAt
  // are filtered in code to avoid extra composite indexes (deployments per team
  // are bounded by the slot cap). Mirrors archiveTeamWorkflow's write.
  const deployments = await db
    .collectionGroup("workflows")
    .where("teamId", "==", teamId)
    .get()
  const batch = db.batch()
  batch.delete(ref)
  let archived = 0
  for (const doc of deployments.docs) {
    const data = doc.data()
    if (data.presetKey !== presetKey || data.archivedAt) continue
    batch.update(doc.ref, {
      archivedAt: FieldValue.serverTimestamp(),
      enabled: false,
      updatedAt: FieldValue.serverTimestamp(),
      nextRunAt: FieldValue.delete(),
    })
    archived += 1
  }
  await batch.commit()
  // `archivedDeployments` records the blast radius — removing availability
  // also archived every live deployment of this preset across the team.
  await availabilityAudit({ available: false, archivedDeployments: archived })
  return { ok: true, archived }
})

// ─── Scheduled dispatcher (tick) ──────────────────────────────────────────────

/**
 * Fixed-cadence tick: find scheduled workflows whose `nextRunAt` is due,
 * enqueue a run for each, and advance `nextRunAt` to the next slot. Only
 * enabled schedule workflows carry `nextRunAt`, so the single-field query
 * needs no composite index; `enabled` is re-checked in code as a belt-and-
 * suspenders guard. Missed slots are NOT backfilled — `nextRunAt` advances
 * from now, avoiding a thundering herd after downtime.
 */
export const dispatchScheduledWorkflows = onSchedule(
  {
    schedule: "every 5 minutes",
    timeZone: "UTC",
    retryCount: 1,
    ...SCHEDULED_OPTS,
  },
  async () => {
    const nowMs = Date.now()
    const due = await db
      .collectionGroup("workflows")
      .where("nextRunAt", "<=", Timestamp.fromMillis(nowMs))
      .limit(DISPATCH_BATCH)
      .get()
    if (due.empty) return

    let dispatched = 0
    // Per-tick cache of the custom-workflows gate, keyed by team, so a batch
    // touching many workflows from one team reads the config at most once.
    const gateByTeam = new Map<string, boolean>()
    for (const doc of due.docs) {
      const wf = doc.data() as WorkflowDoc
      const teamId = wf.teamId
      // Every skip moves `nextRunAt` on (or clears it), so skipped docs can't
      // stay due forever and fill every tick's batch for all other teams.
      const nextSlot = () => {
        if (
          !teamId ||
          wf.enabled === false ||
          wf.archivedAt ||
          wf.trigger?.type !== "schedule"
        ) {
          return FieldValue.delete()
        }
        try {
          return nextRunAtField(true, wf.trigger, nowMs)
        } catch {
          // A schedule that can't be computed has no next slot.
          return FieldValue.delete()
        }
      }
      const skip = () => doc.ref.update({ nextRunAt: nextSlot() })
      if (
        !teamId ||
        wf.enabled === false ||
        wf.archivedAt ||
        wf.trigger?.type !== "schedule"
      ) {
        await skip()
        continue
      }
      // Paused connections skip this slot.
      if (!(await workflowConnectionActive(teamId, wf))) {
        await skip()
        continue
      }
      // Usage gate: skip CUSTOM workflows when the team toggle is off.
      if (!wf.presetKey) {
        let ok = gateByTeam.get(teamId)
        if (ok === undefined) {
          ok = await customWorkflowsEnabled(teamId)
          gateByTeam.set(teamId, ok)
        }
        if (!ok) {
          await skip()
          continue
        }
      }
      try {
        await enqueueRunsForAudience(
          doc.ref,
          {
            teamId,
            workflowId: doc.id,
            triggeredBy: { type: "schedule" },
            // The due slot: stable until `nextRunAt` advances below, so a
            // retried tick re-creates the same run docs.
            occurrence: (doc.get("nextRunAt") as Timestamp).toMillis(),
          },
          wf
        )
        await doc.ref.update({
          nextRunAt: Timestamp.fromMillis(
            computeNextRunMs(wf.trigger.schedule, nowMs)
          ),
          lastEnqueuedAt: FieldValue.serverTimestamp(),
        })
        dispatched++
      } catch (err) {
        logger.warn("[workflows] dispatch failed for one workflow", {
          teamId,
          workflowId: doc.id,
          errorMessage: err instanceof Error ? err.message : String(err),
        })
        // A workflow that keeps failing gives up this slot, not the batch.
        await skip().catch(() => undefined)
      }
    }
    logger.info("[workflows] dispatch tick complete", {
      due: due.size,
      dispatched,
    })
  }
)

// ─── Content-event triggers ───────────────────────────────────────────────────

/**
 * One trigger per node scope. When a human edits a code/write node, enqueue a
 * run for each enabled `event` workflow bound to that scope + workspace.
 * Guards against re-fire loops: skips deletes, content-unchanged writes (which
 * include the embed-on-write trigger's writeback), and writes authored by an
 * agent member (so an agent's own edit can't retrigger workflows).
 */
function makeWorkflowTrigger(scope: WorkspaceNodeScope) {
  return onDocumentWritten(
    {
      document: `teams/{teamId}/workspaces/{workspaceId}/${scope}/{nodeId}`,
      ...TRIGGER_OPTS,
    },
    async (event) => {
      const teamId = event.params.teamId as string
      const workspaceId = event.params.workspaceId as string
      const nodeId = event.params.nodeId as string
      const before = event.data?.before?.data()
      const after = event.data?.after?.data()

      if (!after) return // deletion — nothing to react to
      if (before && before.content === after.content) return // no content change

      // Skip agent-authored writes to break agent-edit → trigger → agent-edit
      // loops. Agent ids look like uids, so resolve the membership kind.
      const updatedBy =
        typeof after.updatedBy === "string" ? after.updatedBy : null
      if (updatedBy) {
        const member = await db
          .doc(`teams/${teamId}/memberships/${updatedBy}`)
          .get()
        if (member.exists && member.data()?.kind === "agent") return
      }

      // Workflows for this workspace live in its own subcollection now.
      const candidates = await db
        .collection(workflowsPath(teamId, workspaceId))
        .get()
      // Resolved lazily once per event (only if a custom candidate appears).
      let customGate: boolean | null = null
      for (const doc of candidates.docs) {
        const wf = doc.data() as WorkflowDoc
        const trig = wf.trigger
        if (
          wf.enabled === false ||
          wf.archivedAt ||
          !(await workflowConnectionActive(teamId, wf))
        )
          continue
        if (trig?.type !== "event" || trig.scope !== scope) continue
        // Usage gate: skip CUSTOM workflows when the team toggle is off.
        if (!wf.presetKey) {
          if (customGate === null) {
            customGate = await customWorkflowsEnabled(teamId)
          }
          if (!customGate) continue
        }

        // Debounce: coalesce a burst of edits into at most one run per window
        // (leading-edge — the first edit fires, later ones inside the window
        // are suppressed). Bounds cost when a doc is saved repeatedly.
        const debounceMs = (trig.debounceMinutes ?? 0) * 60_000
        if (debounceMs > 0) {
          const last =
            (
              doc.data().lastEventEnqueuedAt as Timestamp | undefined
            )?.toMillis() ?? 0
          if (Date.now() - last < debounceMs) continue
        }

        // One enqueue per (workflow, triggering event) even on redelivery.
        await runIdempotentEvent(
          { key: makeEventIdempotencyKey(`workflowEvent:${doc.id}`, event.id) },
          async () => {
            await enqueueRunsForAudience(
              doc.ref,
              {
                teamId,
                workflowId: doc.id,
                triggeredBy: { type: "event", scope, nodeId },
                triggerEventId: event.id,
                occurrence: event.id,
                // Attach the node that changed so the agent can scan it.
                triggerNode: { scope, nodeId },
              },
              wf
            )
            if (debounceMs > 0) {
              await doc.ref.update({
                lastEventEnqueuedAt: FieldValue.serverTimestamp(),
              })
            }
          }
        )
      }
    }
  )
}

export const runWorkflowsOnCodeWrite = makeWorkflowTrigger("code")
export const runWorkflowsOnWriteWrite = makeWorkflowTrigger("write")

// ─── Completion notifications ─────────────────────────────────────────────────

/**
 * Resolve an agent's display name. Built-ins (`_`-prefixed) have no
 * `agents/{id}` doc — their name lives in the static registry; custom agents
 * read it from their Firestore doc. Shared by the run-completion notification
 * and the review-replay path.
 */
async function resolveAgentName(
  teamId: string,
  agentId: string
): Promise<string> {
  if (!agentId) return "Agent"
  if (isBuiltInAgentId(agentId)) {
    return BUILT_IN_AGENTS_BY_ID[agentId]?.name ?? "Agent"
  }
  const agentSnap = await db.doc(`${integrationsPath(teamId)}/${agentId}`).get()
  return (agentSnap.data()?.name as string | undefined) ?? "Agent"
}

/**
 * The run outcomes worth telling a human about, with the label + email accent
 * colour shown in the notification. Routine `success` and `skipped` are
 * intentionally absent — notifying on every scheduled success would flood
 * inboxes. `applied`/`partially_applied`/`cancelled` happen at human review
 * time (handled on screen), so they're not here either.
 */
const RUN_NOTIFY: Partial<
  Record<
    RunStatus,
    {
      label: string
      kind: "review" | "error" | "blocked" | "done" | "paused"
      color: string
    }
  >
> = {
  awaiting_review: {
    label: "Awaiting review",
    kind: "review",
    color: "#7c3aed",
  },
  error: { label: "Error", kind: "error", color: "#dc2626" },
  blocked: { label: "Blocked", kind: "blocked", color: "#d97706" },
}

/** Human label for a run's trigger (mirrors the client `runTriggerOptions`). */
function runTriggerLabel(triggeredBy: unknown): string {
  const type =
    triggeredBy && typeof triggeredBy === "object"
      ? (triggeredBy as { type?: unknown }).type
      : undefined
  if (type === "schedule") return "Schedule"
  if (type === "event") return "Content change"
  if (type === "manual") return "Manual"
  return "—"
}

/**
 * Tell members their opt-in to a per-member workflow stopped running without
 * them turning it off (instructions edited, audience switched, the agent or
 * its connected apps changed). Reuses the `workflow.run` type so the same
 * per-user channel preferences apply. Best-effort, like every notification
 * here: a failure is logged, never thrown.
 */
async function notifyOptInChange(params: {
  teamId: string
  workflowId: string
  workflowName: string
  uids: string[]
  message: string
}): Promise<void> {
  if (params.uids.length === 0) return
  try {
    const members = await db.getAll(
      ...params.uids.map((uid) =>
        db.doc(`teams/${params.teamId}/memberships/${uid}`)
      )
    )
    const workflowName = params.workflowName || "Workflow"
    await sendNotificationToMany(
      members
        .filter((m) => m.exists)
        .map((m) => ({
          userId: m.id,
          userEmail: m.data()?.user?.email,
          type: "workflow.run" as const,
          title: `${workflowName}: Paused`,
          description: params.message,
          url: "/workflows",
          source: { entityType: "workflow", entityId: params.workflowId },
          emailData: {
            templateData: {
              workflowName,
              statusLabel: "Paused",
              statusColor: "#d97706",
              notice: params.message,
            },
          },
        }))
    )
  } catch (err) {
    logger.warn("[workflows] opt-in notification failed", {
      teamId: params.teamId,
      workflowId: params.workflowId,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * Notify team admins/owners when a run finishes in a noteworthy state
 * (awaiting review, error, blocked) — a no-op for every other status. Reuses
 * the shared notifier (`sendNotificationToMany`), so per-user channel/category
 * preferences and the `workflow.run` email template apply automatically.
 *
 * Best-effort: any failure is logged and swallowed so it can never throw out of
 * the worker. A thrown error there could trigger a Cloud Functions retry, which
 * would re-run the LLM turn and double-spend.
 */
async function notifyRunCompletion(params: {
  teamId: string
  workspaceId: string
  runId: string
  workflow: WorkflowDoc | undefined
  run: FirebaseFirestore.DocumentData
  status: RunStatus
  extra: Record<string, unknown>
  /** Per-member run: the member's opt-in (their "Notify me" preference). */
  subscriber?: WorkflowSubscriber | null
  /** Per-member run: this failure just paused the member's opt-in. */
  pausedForFailures?: boolean
}): Promise<void> {
  // A per-member run is FOR one member: they alone hear about it, and a
  // routine success is the whole point (their result is ready), not noise.
  const forUid = typeof params.run.forUid === "string" ? params.run.forUid : ""
  // "Notify me" off mutes a member's routine results and one-off failures.
  // The pause notice still goes out: it's sent once and needs their action.
  if (
    forUid &&
    !params.pausedForFailures &&
    params.subscriber?.notify === false
  )
    return
  const meta = params.pausedForFailures
    ? { label: "Paused", kind: "paused" as const, color: "#d97706" }
    : (RUN_NOTIFY[params.status] ??
      (forUid && params.status === "success"
        ? { label: "Ready", kind: "done" as const, color: "#16a34a" }
        : undefined))
  if (!meta) return // only the noteworthy statuses notify

  try {
    const { teamId, workspaceId, workflow, run, extra } = params

    let recipients: { userId: string; email?: string }[]
    if (forUid) {
      const member = await db.doc(`teams/${teamId}/memberships/${forUid}`).get()
      if (!member.exists) return
      recipients = [{ userId: forUid, email: member.data()?.user?.email }]
    } else {
      recipients = await getTeamAdminsAndOwners(teamId)
    }
    if (recipients.length === 0) return

    const workflowName = workflow?.name || "Workflow"
    const agentName = await resolveAgentName(
      teamId,
      typeof run.agentId === "string" ? run.agentId : ""
    )

    // Workspace name is decorative — never let it block the notification.
    let workspaceName = ""
    try {
      const wsSnap = await db
        .doc(`teams/${teamId}/workspaces/${workspaceId}`)
        .get()
      workspaceName = (wsSnap.data()?.name as string | undefined) ?? ""
    } catch {
      workspaceName = ""
    }

    // The run's lightweight change summaries (parallel to proposedChanges).
    const changesRaw = Array.isArray(extra.changes)
      ? (extra.changes as Record<string, unknown>[])
      : []
    const changeCount = changesRaw.length
    const changeList = changesRaw.slice(0, 5).map((c) => ({
      op: typeof c.op === "string" ? c.op : "change",
      summary: typeof c.summary === "string" ? c.summary : "",
    }))

    const usage = (extra.usage ?? run.usage ?? null) as {
      inputTokens?: number
      outputTokens?: number
      estimatedCostUsd?: number
    } | null
    const tokenTotal = usage
      ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
      : 0
    const costUsd =
      usage && typeof usage.estimatedCostUsd === "number"
        ? `$${usage.estimatedCostUsd.toFixed(2)}`
        : ""

    // A per-member result is that member's private data (it may quote their
    // Drive or Gmail): it stays in their chat and never rides a notification
    // or an email out of the app.
    const replyPreview =
      !forUid && typeof extra.replyPreview === "string"
        ? extra.replyPreview
        : ""
    const errorMessage = typeof extra.error === "string" ? extra.error : ""
    const triggerLabel = runTriggerLabel(run.triggeredBy)

    const title = `${workflowName}: ${meta.label}`
    let description: string
    if (meta.kind === "review") {
      const noun = changeCount === 1 ? "change" : "changes"
      description = `${changeCount} ${noun} staged for review · via ${triggerLabel}`
    } else if (meta.kind === "error") {
      description = errorMessage ? `Run failed: ${errorMessage}` : "Run failed."
    } else if (meta.kind === "done") {
      description = "Your run finished. Open the chat to see the result."
    } else if (meta.kind === "paused") {
      description = `Paused after ${SUBSCRIBER_FAILURE_LIMIT} failed runs in a row. Fix the problem, then turn on Run for me again.`
    } else {
      description = errorMessage
        ? `Run blocked: ${errorMessage}`
        : "Run blocked (over budget or not entitled)."
    }
    description = description.slice(0, 160)

    const workflowId =
      typeof run.workflowId === "string" ? run.workflowId : params.runId

    const templateData = {
      workflowName,
      statusLabel: meta.label,
      statusColor: meta.color,
      isReview: meta.kind === "review",
      isError: meta.kind === "error",
      isBlocked: meta.kind === "blocked",
      triggerLabel,
      agentName,
      workspaceName,
      changeCount,
      changeList,
      replyPreview,
      errorMessage,
      notice: meta.kind === "paused" ? description : "",
      tokens: tokenTotal ? tokenTotal.toLocaleString("en-US") : "",
      costUsd,
    }

    await sendNotificationToMany(
      recipients.map((m) => ({
        userId: m.userId,
        userEmail: m.email,
        type: "workflow.run" as const,
        title,
        description,
        // Run history is admin-only; a member's own result is their session.
        url:
          forUid && typeof extra.sessionId === "string"
            ? `/bot/${encodeURIComponent(extra.sessionId)}`
            : forUid
              ? "/workflows"
              : "/runs",
        source: { entityType: "workflow", entityId: workflowId },
        emailData: { templateData },
      }))
    )
  } catch (err) {
    logger.warn("[workflows] run-completion notification failed", {
      teamId: params.teamId,
      runId: params.runId,
      status: params.status,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

// ─── Worker ───────────────────────────────────────────────────────────────────

/**
 * Execute a queued run: run the agent headlessly, then record the outcome on
 * the run + its workflow. Errors are caught and written as a terminal status
 * (never rethrown) so Cloud Functions doesn't auto-retry an LLM turn — a
 * double-retry would double-spend. The idempotency wrapper only guards against
 * duplicate delivery of the same create event.
 */
export const executeWorkflowRun = onDocumentCreated(
  {
    document: "teams/{teamId}/workspaces/{workspaceId}/workflowRuns/{runId}",
    ...GENKIT_OPTS,
    // postmarkApiKey: the worker emails admins on noteworthy run outcomes
    // (awaiting_review / error / blocked) via notifyRunCompletion.
    // The OAuth pair: connection tools may run during a headless turn (P1
    // they fail-soft with "not connected", but the refresh path must never
    // die on a missing binding instead of a missing secret).
    secrets: [
      ...aiProviderSecrets,
      postmarkApiKey,
      ...CONNECTION_OAUTH_SECRETS,
    ],
  },
  async (event) => {
    const snap = event.data
    if (!snap) return
    const run = snap.data()
    if (run.status !== "queued") return // only fresh runs

    const teamId = event.params.teamId as string
    const workspaceId = event.params.workspaceId as string

    await runIdempotentEvent(
      { key: makeEventIdempotencyKey("executeWorkflowRun", event.id) },
      async () => {
        const workflowRef = db.doc(
          `${workflowsPath(teamId, workspaceId)}/${run.workflowId}`
        )
        await snap.ref.update({
          status: "running" satisfies RunStatus,
          startedAt: FieldValue.serverTimestamp(),
        })

        // Per-member run: the member it is for, and (resolved below, before
        // any finish() call) their opt-in.
        const forUid = typeof run.forUid === "string" ? run.forUid : undefined
        let subscriber: WorkflowSubscriber | null = null

        const finish = async (
          status: RunStatus,
          extra: Record<string, unknown> = {}
        ) => {
          await snap.ref.update({
            status,
            finishedAt: FieldValue.serverTimestamp(),
            ...extra,
          })
          // Best-effort lastRun stamp (the doc may be gone). A per-member
          // run stamps the member's OWN opt-in, never the member-readable
          // workflow doc — one member's outcome isn't everyone's business,
          // and concurrent members would overwrite each other anyway.
          const lastRun = {
            lastRunAt: FieldValue.serverTimestamp(),
            lastRunStatus: status,
          }
          let pausedForFailures = false
          if (forUid) {
            // A broken or expired account would otherwise fail (and notify)
            // on every tick forever: pause after a streak and say so once.
            const streak = nextFailureStreak(subscriber?.failures, status)
            pausedForFailures = streak.pause
            await subscribersOf(workflowRef)
              .doc(forUid)
              .update({
                ...lastRun,
                failures: streak.failures,
                ...(streak.pause ? { paused: "failures" } : {}),
              })
              .catch(() => undefined)
          } else {
            await workflowRef.update(lastRun).catch(() => undefined)
          }

          // Best-effort: notify admins/owners on noteworthy outcomes (awaiting
          // review / error / blocked). A no-op for routine success; guarded
          // internally so it can never throw and trigger a worker retry. `wf`
          // is resolved above before any finish() call, so the closure is safe.
          await notifyRunCompletion({
            teamId,
            workspaceId,
            runId: snap.ref.id,
            workflow: wf,
            run,
            status,
            extra,
            subscriber,
            pausedForFailures,
          })
        }

        // The workflow may have been disabled/deleted between enqueue and now.
        const wfSnap = await workflowRef.get()
        const wf = wfSnap.data() as WorkflowDoc | undefined
        if (
          !wfSnap.exists ||
          wf?.enabled === false ||
          wf?.archivedAt ||
          (wf && !(await workflowConnectionActive(teamId, wf)))
        ) {
          await snap.ref.update({
            status: "skipped" satisfies RunStatus,
            finishedAt: FieldValue.serverTimestamp(),
            error: "Workflow was disabled or removed before it ran.",
          })
          return
        }
        // Usage gate (authoritative backstop): a CUSTOM workflow can't run
        // when the team toggle is off, even if a run was already enqueued.
        if (wf && !wf.presetKey && !(await customWorkflowsEnabled(teamId))) {
          await snap.ref.update({
            status: "skipped" satisfies RunStatus,
            finishedAt: FieldValue.serverTimestamp(),
            error: CUSTOM_WORKFLOWS_OFF,
          })
          return
        }

        // Per-member run: re-validate the opt-in LIVE, so opting out, a
        // prompt edit (revision bump), leaving the team, being excluded from
        // the workspace, or a change to what the agent can reach stops even
        // runs that were already queued.
        if (forUid) {
          const skip = async (error: string) =>
            snap.ref.update({
              status: "skipped" satisfies RunStatus,
              finishedAt: FieldValue.serverTimestamp(),
              error,
            })
          const [sub, memberRole, participation] = await Promise.all([
            loadSubscriber(workflowRef, forUid),
            getMembershipRoleOrNull(teamId, forUid),
            resolveParticipation(teamId, workspaceId, forUid),
          ])
          subscriber = sub
          // Same bar as opting in: a member made a guest since then stops
          // spending the team's budget.
          const effective = participation.excluded
            ? null
            : effectiveRole(memberRole, participation.role)
          if (
            !wf ||
            !sub ||
            !runRecipients(wf, [sub]).includes(forUid) ||
            !memberRole ||
            !RoleGroups.MEMBERS.some((r) => r === effective)
          ) {
            await skip("The member is no longer opted in to this workflow.")
            return
          }
          const live = await liveFingerprint(teamId, run.agentId)
          if (fingerprintWidened(sub.fingerprint, live)) {
            // Same effect as a stale `consentRev`: no run until the member
            // re-approves. Marking it paused also makes this notice one-off.
            await subscribersOf(workflowRef)
              .doc(forUid)
              .update({ paused: "tools" })
            await notifyOptInChange({
              teamId,
              workflowId: run.workflowId,
              workflowName: wf.name,
              uids: [forUid],
              message:
                "This workflow's agent or connected apps changed. Turn on Run for me again to keep it running for you.",
            })
            await skip(
              "The workflow's agent or connected apps changed since the member opted in."
            )
            return
          }
        }

        // A per-member run never applies edits: it carries one member's
        // private data, so nothing may land in shared workspace content.
        // ponytail: edits are staged then dropped; add member-approved
        // changesets if personal workflows ever need to write.
        const updateMode: "automatic" | "require_review" =
          !forUid && run.updateMode === "automatic"
            ? "automatic"
            : "require_review"
        const targetScope =
          (run.targetScope as WorkspaceNodeScope | null | undefined) ?? null

        // Auto-apply runs apply unattended by design. Spend is bounded by
        // assertWithinBudget inside runAgentTurn (plan allowance, or the
        // team's own monthlyTokenCap when lower) — no entitlement gate.

        // Only a per-member run carries a personal account — the member's
        // own. bot.ts also makes that member the session owner, so the
        // result is their private chat.
        const connectionsActsAsUid = forUid

        try {
          if (wf?.connectionProvider) {
            await assertConnectionAvailable(
              teamId,
              wf.connectionProvider,
              connectionsActsAsUid
            )
          }
          // One ongoing chat per workflow per member (see `runSessionPlan`):
          // continue it, start a new one when it is gone or full (stored
          // below), or skip while the member is mid-turn in it.
          const priorSessionId = subscriber?.sessionId
          let sessionId: string | undefined
          if (forUid && priorSessionId) {
            const prior = await readSessionDoc(
              teamId,
              workspaceId,
              priorSessionId
            )
            const plan = runSessionPlan(
              prior,
              forUid,
              !!prior &&
                (await sessionTurnPending(
                  { teamId, workspaceId, sessionId: priorSessionId },
                  prior.headSnapshotId
                ))
            )
            if (plan === "skip") {
              await snap.ref.update({
                status: "skipped" satisfies RunStatus,
                finishedAt: FieldValue.serverTimestamp(),
                error:
                  "The member was in the middle of a reply in this workflow's chat.",
              })
              return
            }
            if (plan === "continue") sessionId = priorSessionId
          }
          const result = await runHeadlessAgentTurn({
            agentId: run.agentId,
            teamId,
            workspaceId: run.workspaceId,
            // Per-member runs get no write tools (bot.ts), so no prompt
            // caveat about edits is needed.
            message: run.prompt,
            sessionId,
            contextNodes: run.contextNodes ?? [],
            updateMode,
            targetScope,
            // The Default agent may hand off to a team specialist mid-run; a
            // specific picked agent runs alone (the admin chose it). The
            // handed-off turn inherits this run's capture + metering.
            allowTransfer: run.agentId === DEFAULT_AGENT_ID,
            connectionsActsAsUid,
          })
          if (wf?.connectionProvider) {
            await assertConnectionAvailable(
              teamId,
              wf.connectionProvider,
              connectionsActsAsUid
            )
          }

          const usage = {
            model: result.usage.model,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            estimatedCostUsd: estimateTokenCostUsd(
              result.usage.model,
              result.usage.inputTokens,
              result.usage.outputTokens
            ),
          }
          // Lightweight summaries on the run doc; full payloads (for replay)
          // go in the proposedChanges subcollection for require_review runs.
          const changeSummaries = result.changes.map((c) => ({
            scope: c.scope,
            nodeId: c.nodeId ?? null,
            op: c.op,
            summary: c.summary,
            sourceNodeId: c.sourceNodeId ?? null,
          }))

          if (forUid) {
            if (result.sessionId !== priorSessionId) {
              // Best-effort: a miss only means the next run starts a new chat.
              await subscribersOf(workflowRef)
                .doc(forUid)
                .update({ sessionId: result.sessionId })
                .catch(() => {})
            }
            // No reply preview: the run doc is admin-readable and outlives
            // the member's chat. The run links to the session instead.
            await finish("success", {
              sessionId: result.sessionId,
              usage,
              changes: [],
            })
          } else if (
            updateMode === "require_review" &&
            result.changes.length > 0
          ) {
            // Nothing staged = nothing to review: that run falls through to
            // a plain success below instead of paging admins.
            // One doc per change keeps the run doc under Firestore's 1MB cap.
            const batch = db.batch()
            result.changes.forEach((c, i) => {
              batch.set(snap.ref.collection("proposedChanges").doc(String(i)), {
                index: i,
                op: c.op,
                scope: c.scope,
                nodeId: c.nodeId ?? null,
                summary: c.summary,
                sourceNodeId: c.sourceNodeId ?? null,
                input: c.input,
              })
            })
            await batch.commit()
            await finish("awaiting_review", {
              sessionId: result.sessionId,
              replyPreview: result.reply.slice(0, REPLY_PREVIEW_MAX),
              usage,
              changes: changeSummaries,
            })
          } else {
            await finish("success", {
              sessionId: result.sessionId,
              replyPreview: result.reply.slice(0, REPLY_PREVIEW_MAX),
              usage,
              changes: changeSummaries,
            })
          }
        } catch (err) {
          const code = (err as { code?: string }).code
          const message = err instanceof Error ? err.message : String(err)
          // Over-budget is a distinct, expected outcome (not a failure).
          const status: RunStatus =
            code === "resource-exhausted" ? "blocked" : "error"
          logger.warn("[workflows] run finished with non-success", {
            teamId,
            workflowId: run.workflowId,
            runId: event.params.runId,
            status,
            message,
          })
          await finish(status, { error: message.slice(0, 500) })
        }
      }
    )
  }
)
