/**
 * Bot session metadata callables — load, find-by-pinned-node, visibility,
 * settings, rename, archive, delete.
 *
 * These are plain callables (no Genkit streaming). Each declares its outer ring
 * through {@link defineCallable} — `auth: "verified"` + `appCheck: true` + a Zod
 * `input` schema — so the handler writes only business logic. Each operates on a
 * single session doc at
 *   teams/{teamId}/workspaces/{workspaceId}/botSessions/{sessionId}
 *
 * Extracted from `bot.ts` so that file can focus on the chat-flow orchestration
 * (streaming, agent dispatch, tool calling). The CRUD callables share
 * `readSessionDoc` + `pinnedNodeKey` with the chat flow but don't touch its
 * streaming machinery — clean extraction.
 *
 * Permission model:
 *   - load: owner OR (visibility === "shared" AND team member)
 *   - findByPinnedNode: any team member (returns at most their own pin)
 *   - updateVisibility: owner OR team admin
 *   - settings / switch version: anyone who can send (`assertCanEdit`)
 *   - pin: anyone who can open it (`assertCanOpen`); each member has their own
 *   - rename / archive / delete: owner OR team admin (`assertCanMutate`)
 */

import { FieldValue, Timestamp } from "firebase-admin/firestore"
import { HttpsError } from "firebase-functions/v2/https"
import { z } from "zod"
import { normalizeActiveAgentIdForStorage } from "./agents.js"
import { buildContext, logEvent } from "./audit.js"
import {
  acquireSessionTurnLock,
  canEditChat,
  extractChatMessages,
  getMembershipRole,
  pinnedNodeKey,
  projectChatRecord,
  readSessionDoc,
  readSnapshotThread,
  requestTurnStop,
  writeRawSnapshot,
  type ChatMessage,
  type SessionVisibility,
} from "./bot.js"
import {
  branchLeaf,
  forkThread,
  isBranch,
  type SnapshotChildren,
} from "./botBranches.js"
import { deleteBotSessionData } from "./botSnapshotStore.js"
import { defineCallable } from "./defineCallable.js"
import {
  ADMIN_VIEW_KINDS,
  BOT_AGENT_MODELS,
  BOT_CHAT_EFFORTS,
  BOT_CHAT_MODES,
  BOT_TOOL_PERMISSION_MODES,
  adminViewGrantId,
  type AdminViewKind,
} from "./domain.js"
import { db } from "./firebase.js"
import { isAdminRole } from "./permissions.js"
import { adminViewExpiry } from "./privacyCore.js"
import { SESSION_READ_CALLABLE_OPTS } from "./runtimeConfig.js"
import { generateId } from "./utilities.js"
import { assertNotExcluded, resolveParticipation } from "./workspaceRoles.js"

/** The three-part address every session callable needs to resolve one doc. */
const sessionTargetSchema = z.object({
  teamId: z.string().min(1),
  workspaceId: z.string().min(1),
  sessionId: z.string().min(1),
})

// ===========================================================================
// Read: loadBotSession
// ===========================================================================

interface LoadBotSessionResponse {
  sessionId: string
  /** The snapshot these messages come from (the chat's head). */
  headSnapshotId: string | null
  /** Includes `segments` for agent messages with tool calls. */
  messages: ChatMessage[]
}

/**
 * Read a chat's transcript: the head snapshot's thread, projected into
 * bubbles. Clients call this on open and again whenever the record's
 * `headSnapshotId` moves. Allowed when the caller is the owner OR the session's
 * visibility is "shared" and the caller is a team member.
 */
export const loadBotSession = defineCallable({
  name: "loadBotSession",
  auth: "verified",
  appCheck: true,
  opts: SESSION_READ_CALLABLE_OPTS,
  input: sessionTargetSchema,
  handler: async ({ auth, input }): Promise<LoadBotSessionResponse> => {
    const { teamId, workspaceId, sessionId } = input

    const existing = await assertCanOpen(input, auth.uid)

    const head = existing.headSnapshotId
    const thread = head
      ? await readSnapshotThread({ teamId, workspaceId, sessionId }, head)
      : undefined
    return {
      sessionId,
      headSnapshotId: head,
      messages: extractChatMessages(thread),
    }
  },
})

// ===========================================================================
// findBotSessionByPinnedNode — resolve the caller's chat that's pinned to
// a specific workspace node, if any.
// ===========================================================================
//
// The NodeInspectorSidebar's Bot tab calls this on open so each node has a
// stable, resumable chat per user. We key on `pinnedNodeKey` (a single
// composite string of `${ownerUid}:${scope}:${nodeId}`) so the query is a
// single equality clause — no composite index needed. Returns null when no
// session exists yet; the next `sendBotMessage` will create one with the
// matching `pinnedNode`.

interface FindBotSessionByPinnedNodeResponse {
  sessionId: string | null
}

export const findBotSessionByPinnedNode = defineCallable({
  name: "findBotSessionByPinnedNode",
  auth: "verified",
  appCheck: true,
  input: z.object({
    teamId: z.string().min(1),
    workspaceId: z.string().min(1),
    scope: z.enum(["code", "write"]),
    nodeId: z.string().min(1),
  }),
  handler: async ({
    auth,
    input,
  }): Promise<FindBotSessionByPinnedNodeResponse> => {
    const { teamId, workspaceId, scope, nodeId } = input

    // Membership gate — non-members shouldn't even know whether the session
    // exists. We don't widen access for shared sessions here: the Bot tab is a
    // per-user "ask about this node" view; collab chats live on the bot page's
    // history sidebar.
    await getMembershipRole(teamId, auth.uid)

    // Multiple pinned chats can exist for the same (user, node) pair — each
    // "new chat" click in the inspector creates another. We resume the most
    // recently active one by default; the history list shows the rest.
    const snap = await db
      .collection(`teams/${teamId}/workspaces/${workspaceId}/botSessions`)
      .where("pinnedNodeKey", "==", pinnedNodeKey(auth.uid, scope, nodeId))
      .orderBy("updatedAt", "desc")
      .limit(1)
      .get()

    if (snap.empty) return { sessionId: null }
    return { sessionId: snap.docs[0].id }
  },
})

// ===========================================================================
// Update visibility
// ===========================================================================

interface UpdateBotSessionVisibilityResponse {
  sessionId: string
  visibility: SessionVisibility
}

/**
 * Change a session's visibility. Only the session owner can change it: an
 * admin reads someone else's private chat through the logged admin-view
 * grant, never by sharing it. The "public" mode is rejected by the schema — its read path is not
 * yet implemented and we don't want orphaned-public sessions accruing.
 */
export const updateBotSessionVisibility = defineCallable({
  name: "updateBotSessionVisibility",
  auth: "verified",
  appCheck: true,
  input: sessionTargetSchema.extend({
    visibility: z.enum(["private", "shared"]),
  }),
  handler: async ({
    auth,
    input,
    request,
  }): Promise<UpdateBotSessionVisibilityResponse> => {
    const { teamId, workspaceId, sessionId, visibility } = input

    await getMembershipRole(teamId, auth.uid)
    const existing = await readSessionDoc(teamId, workspaceId, sessionId)
    if (!existing) {
      throw new HttpsError("not-found", "Session not found.")
    }

    if (existing.ownerUid !== auth.uid) {
      throw new HttpsError(
        "permission-denied",
        "Only the owner can change visibility."
      )
    }

    if (existing.visibility === visibility) {
      return { sessionId, visibility }
    }

    await db
      .doc(`teams/${teamId}/workspaces/${workspaceId}/botSessions/${sessionId}`)
      .set(
        {
          visibility,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )

    // Audited: flipping a private session to "shared" exposes the owner's
    // conversation to the whole team.
    //
    // Logged after the write rather than inside a transaction: this callable
    // does a plain merge-set, and wrapping it in one just to co-commit the log
    // would mean threading a transaction through `readSessionDoc` and
    // `getMembershipRole` in bot.ts. A write that lands with a failed log is
    // the accepted ceiling here, same as connections.ts / workflows.ts.
    await logEvent({
      teamId,
      workspaceId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined },
      action: "session.visibility.update",
      resource: { type: "session", id: sessionId, parentId: workspaceId },
      context: buildContext(request),
      changes: {
        fields: ["visibility"],
        before: {
          visibility: existing.visibility,
          ownerUid: existing.ownerUid,
        },
        after: { visibility, ownerUid: existing.ownerUid },
      },
    })

    return { sessionId, visibility }
  },
})

// ===========================================================================
// CRUD: rename, archive, delete
// ===========================================================================

const TITLE_LIMIT = 120

/**
 * Owner OR team admin can mutate (rename / archive / pin / delete). Returns the
 * session it just authorized against so a caller that audits (delete) can name
 * the OWNER without re-reading the doc.
 */
async function assertCanMutate(
  teamId: string,
  workspaceId: string,
  sessionId: string,
  uid: string
): Promise<NonNullable<Awaited<ReturnType<typeof readSessionDoc>>>> {
  const role = await getMembershipRole(teamId, uid)
  const existing = await readSessionDoc(teamId, workspaceId, sessionId)
  if (!existing) {
    throw new HttpsError("not-found", "Session not found.")
  }
  const isOwner = existing.ownerUid === uid
  if (!isOwner && !isAdminRole(role)) {
    throw new HttpsError(
      "permission-denied",
      "Only the owner or a team admin can modify this chat."
    )
  }
  return existing
}

/** The chat's owner, or any workspace member once it's shared. */
async function assertCanOpen(
  { teamId, workspaceId, sessionId }: z.infer<typeof sessionTargetSchema>,
  uid: string
): Promise<NonNullable<Awaited<ReturnType<typeof readSessionDoc>>>> {
  await getMembershipRole(teamId, uid)
  await assertNotExcluded(teamId, workspaceId, uid)

  const existing = await readSessionDoc(teamId, workspaceId, sessionId)
  if (!existing) throw new HttpsError("not-found", "Session not found.")
  if (existing.ownerUid !== uid && existing.visibility !== "shared") {
    throw new HttpsError(
      "permission-denied",
      "You don't have access to this chat."
    )
  }
  return existing
}

/** Anyone who can send in the chat (see `canEditChat`), while it's active. */
async function assertCanEdit(
  target: z.infer<typeof sessionTargetSchema>,
  uid: string
): Promise<NonNullable<Awaited<ReturnType<typeof readSessionDoc>>>> {
  const { teamId, workspaceId, sessionId } = target
  const [role, participation, existing] = await Promise.all([
    getMembershipRole(teamId, uid),
    resolveParticipation(teamId, workspaceId, uid),
    readSessionDoc(teamId, workspaceId, sessionId),
  ])
  if (participation.excluded) {
    throw new HttpsError(
      "permission-denied",
      "You are not a member of this workspace."
    )
  }
  if (!existing) throw new HttpsError("not-found", "Session not found.")
  if (existing.archived) {
    throw new HttpsError(
      "failed-precondition",
      "This chat is archived. Restore it before changing it."
    )
  }
  if (!canEditChat(uid, existing, role, participation.role)) {
    throw new HttpsError(
      "permission-denied",
      "You don't have permission to change this chat."
    )
  }
  return existing
}

/**
 * Save the composer's per-chat settings the moment they are picked. Only the
 * fields sent are written. Mode, model, effort and agent belong to the chat;
 * the tool permission is stored under the caller's own uid, because tools act
 * through the sender's accounts and one member's "allow" must never apply to
 * another. Values are stored as picked: every turn re-checks the model and
 * agent at dispatch. Doesn't bump `updatedAt` (a setting isn't activity).
 */
export const updateBotSessionSettings = defineCallable({
  name: "updateBotSessionSettings",
  auth: "verified",
  appCheck: true,
  input: sessionTargetSchema.extend({
    mode: z.enum(BOT_CHAT_MODES).optional(),
    model: z.enum(BOT_AGENT_MODELS).optional(),
    effort: z.enum(BOT_CHAT_EFFORTS).nullable().optional(),
    activeAgentId: z.string().max(200).nullable().optional(),
    toolPermissionMode: z.enum(BOT_TOOL_PERMISSION_MODES).optional(),
  }),
  handler: async ({ auth, input }): Promise<{ sessionId: string }> => {
    const { teamId, workspaceId, sessionId } = input
    await assertCanEdit(input, auth.uid)

    const update: Record<string, unknown> = {}
    if (input.mode) update.lastMode = input.mode
    if (input.model) update.lastModel = input.model
    if (input.effort !== undefined) update.lastEffort = input.effort
    if (input.activeAgentId !== undefined) {
      update.activeAgentId = normalizeActiveAgentIdForStorage(
        input.activeAgentId
      )
    }
    if (input.toolPermissionMode) {
      update.toolPermissionModes = { [auth.uid]: input.toolPermissionMode }
    }
    await db
      .doc(`teams/${teamId}/workspaces/${workspaceId}/botSessions/${sessionId}`)
      .set(update, { merge: true })

    return { sessionId }
  },
})

interface RenameBotSessionResponse {
  sessionId: string
  title: string
}

export const renameBotSession = defineCallable({
  name: "renameBotSession",
  auth: "verified",
  appCheck: true,
  // `title` is validated as a string here; the trimmed-non-empty check stays in
  // the handler because the stored value is the trimmed-and-truncated form.
  input: sessionTargetSchema.extend({ title: z.string() }),
  handler: async ({ auth, input }): Promise<RenameBotSessionResponse> => {
    const { teamId, workspaceId, sessionId } = input
    const trimmed = input.title.trim().slice(0, TITLE_LIMIT)
    if (!trimmed) {
      throw new HttpsError("invalid-argument", "title is required.")
    }

    await assertCanMutate(teamId, workspaceId, sessionId, auth.uid)

    await db
      .doc(`teams/${teamId}/workspaces/${workspaceId}/botSessions/${sessionId}`)
      .set(
        {
          title: trimmed,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )

    return { sessionId, title: trimmed }
  },
})

interface ArchiveBotSessionResponse {
  sessionId: string
  archived: boolean
}

export const archiveBotSession = defineCallable({
  name: "archiveBotSession",
  auth: "verified",
  appCheck: true,
  input: sessionTargetSchema.extend({ archived: z.boolean() }),
  handler: async ({ auth, input }): Promise<ArchiveBotSessionResponse> => {
    const { teamId, workspaceId, sessionId, archived } = input

    await assertCanMutate(teamId, workspaceId, sessionId, auth.uid)

    await db
      .doc(`teams/${teamId}/workspaces/${workspaceId}/botSessions/${sessionId}`)
      .set(
        {
          archivedAt: archived ? FieldValue.serverTimestamp() : null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )

    return { sessionId, archived }
  },
})

interface PinBotSessionResponse {
  sessionId: string
  pinned: boolean
}

/**
 * Pin or unpin a session. Pinned chats render in a dedicated "Pinned"
 * group at the top of the history sidebar regardless of the active
 * group-by. Unlike archive this deliberately does NOT bump `updatedAt`
 * — pinning is a view preference, not activity, and bumping it would
 * reshuffle the date buckets the chat falls back into when unpinned.
 */
export const pinBotSession = defineCallable({
  name: "pinBotSession",
  auth: "verified",
  appCheck: true,
  input: sessionTargetSchema.extend({ pinned: z.boolean() }),
  handler: async ({ auth, input }): Promise<PinBotSessionResponse> => {
    const { teamId, sessionId, pinned } = input

    await assertCanOpen(input, auth.uid)

    // On the member's own settings, not the chat: everyone who can open a
    // shared chat reads its record.
    await db
      .doc(`teams/${teamId}/memberships/${auth.uid}/settings/preferences`)
      .set(
        { pinnedChats: { [sessionId]: pinned ? true : FieldValue.delete() } },
        { merge: true }
      )

    return { sessionId, pinned }
  },
})

interface DeleteBotSessionResponse {
  sessionId: string
  deleted: true
}

export const deleteBotSession = defineCallable({
  name: "deleteBotSession",
  auth: "verified",
  appCheck: true,
  input: sessionTargetSchema,
  handler: async ({
    auth,
    input,
    request,
  }): Promise<DeleteBotSessionResponse> => {
    const { teamId, workspaceId, sessionId } = input

    const existing = await assertCanMutate(
      teamId,
      workspaceId,
      sessionId,
      auth.uid
    )

    await deleteBotSessionData({ teamId, workspaceId, sessionId })

    // Destructive and admin-reachable: a team admin may delete a member's chat,
    // and the doc is gone afterwards, so this entry is the only surviving trace.
    // `ownerUid` is what makes it answerable — it distinguishes a user clearing
    // their own history from an admin removing someone else's.
    //
    // The session TITLE is deliberately omitted. An admin can delete a session
    // whose visibility is "private" but cannot read one (see the permission
    // model at the top of this file), and titles are auto-generated from the
    // conversation — recording it would publish the content of a private chat
    // into a log every admin can read.
    await logEvent({
      teamId,
      workspaceId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined },
      action: "session.delete",
      resource: { type: "session", id: sessionId, parentId: workspaceId },
      context: buildContext(request),
      changes: {
        fields: ["ownerUid", "visibility"],
        before: {
          ownerUid: existing.ownerUid,
          visibility: existing.visibility,
        },
      },
    })

    return { sessionId, deleted: true }
  },
})

// ===========================================================================
// Branches: switch the version a chat shows; branch a chat into a new one.
// ===========================================================================
//
// Every turn is an immutable snapshot (Genkit's session store); edits and
// regenerations are sibling snapshots under the same parent, filed in the
// record's `snapshotChildren` index. Switching versions just moves the
// record's head; branching copies one snapshot's thread into a new chat.

const snapshotTargetSchema = sessionTargetSchema.extend({
  snapshotId: z.string().min(1),
})

/**
 * Show another version of a reply: move the chat's head to the newest
 * snapshot down that sibling's branch. Changes what every reader of a shared
 * chat sees, so it's gated like sending a message.
 */
export const switchBotSessionBranch = defineCallable({
  name: "switchBotSessionBranch",
  auth: "verified",
  appCheck: true,
  opts: SESSION_READ_CALLABLE_OPTS,
  input: snapshotTargetSchema,
  handler: async ({
    auth,
    input,
  }): Promise<{ sessionId: string; headSnapshotId: string }> => {
    const { teamId, workspaceId, sessionId, snapshotId } = input
    const existing = await assertCanEdit(input, auth.uid)

    // Serialized with turns, so a reply landing mid-switch can't be clobbered.
    const lock = await acquireSessionTurnLock(
      teamId,
      workspaceId,
      sessionId,
      auth.uid
    )
    try {
      const key = { teamId, workspaceId, sessionId }
      const children = ((
        await db
          .doc(
            `teams/${teamId}/workspaces/${workspaceId}/botSessions/${sessionId}`
          )
          .get()
      ).get("snapshotChildren") ?? {}) as SnapshotChildren
      const leaf = isBranch(children, snapshotId)
        ? branchLeaf(children, snapshotId)
        : null
      const thread = leaf ? await readSnapshotThread(key, leaf) : undefined
      if (!leaf || !thread) {
        throw new HttpsError(
          "failed-precondition",
          "That version is no longer in this chat."
        )
      }
      await projectChatRecord(
        { ...key, ownerUid: existing.ownerUid },
        leaf,
        thread
      )
      return { sessionId, headSnapshotId: leaf }
    } finally {
      await lock.release()
    }
  },
})

/**
 * Branch a chat into a new one: copy the thread at `snapshotId` into a fresh,
 * private chat owned by the caller, with the source's per-chat settings.
 * Anyone who can read the source can branch it — the copy holds nothing they
 * couldn't already see. The new chat records where it came from.
 */
export const branchBotSession = defineCallable({
  name: "branchBotSession",
  auth: "verified",
  appCheck: true,
  opts: SESSION_READ_CALLABLE_OPTS,
  input: snapshotTargetSchema,
  handler: async ({ auth, input }): Promise<{ sessionId: string }> => {
    const { teamId, workspaceId, sessionId, snapshotId } = input

    await getMembershipRole(teamId, auth.uid)
    await assertNotExcluded(teamId, workspaceId, auth.uid)
    const sourceRef = db.doc(
      `teams/${teamId}/workspaces/${workspaceId}/botSessions/${sessionId}`
    )
    const source = (await sourceRef.get()).data()
    if (!source) throw new HttpsError("not-found", "Session not found.")
    if (source.ownerUid !== auth.uid && source.visibility !== "shared") {
      throw new HttpsError(
        "permission-denied",
        "You don't have access to this chat."
      )
    }
    const thread = await readSnapshotThread(
      { teamId, workspaceId, sessionId },
      snapshotId
    )
    if (!thread) {
      throw new HttpsError(
        "failed-precondition",
        "That message is no longer in this chat."
      )
    }

    // Two snapshots, so the copied last message can be edited or
    // regenerated in the branch straight away: a root before it, the head.
    const key = {
      teamId,
      workspaceId,
      sessionId: db
        .collection(`teams/${teamId}/workspaces/${workspaceId}/botSessions`)
        .doc().id,
    }
    const rootId = generateId()
    const headId = generateId()
    const { root, head } = forkThread(thread, rootId)
    await writeRawSnapshot(key, rootId, root)
    await writeRawSnapshot(key, headId, head, rootId)

    const sourceTitle =
      typeof source.title === "string" && source.title.trim()
        ? source.title.trim()
        : "New chat"
    const settings = Object.fromEntries(
      ["lastMode", "lastModel", "lastEffort", "activeAgentId"]
        .filter((field) => source[field] !== undefined)
        .map((field) => [field, source[field]])
    )
    // `toolPermissionModes` stays behind: every new chat starts at "Ask".
    await projectChatRecord(
      {
        ...key,
        ownerUid: auth.uid,
        contextNodes: Array.isArray(source.contextNodes)
          ? source.contextNodes
          : [],
      },
      headId,
      head,
      rootId,
      {
        ...settings,
        title: `${sourceTitle.slice(0, TITLE_LIMIT - 9)} (branch)`,
        visibility: "private",
        forkedFrom: { sessionId, snapshotId },
      }
    )
    return { sessionId: key.sessionId }
  },
})

/**
 * Stop the reply running in a chat — the server half of the client's Stop
 * button (a client's disconnect doesn't reliably reach a Cloud Function).
 * Only the turn's own sender can stop it; a no-op when nothing of theirs is
 * running. The turn aborts within moments and drops itself; a resend made
 * meanwhile waits for it instead of being turned away.
 */
export const stopBotTurn = defineCallable({
  name: "stopBotTurn",
  auth: "verified",
  appCheck: true,
  input: sessionTargetSchema,
  handler: async ({ auth, input }): Promise<{ stopped: boolean }> => {
    const { teamId, workspaceId, sessionId } = input
    await getMembershipRole(teamId, auth.uid)
    return {
      stopped: await requestTurnStop(teamId, workspaceId, sessionId, auth.uid),
    }
  },
})

// ===========================================================================
// startAdminView — the logged step before an admin reads private content
// ===========================================================================
//
// Firestore rules no longer let a team admin read other members' PRIVATE
// chats or memories outright: the read needs a live grant doc at
// `workspaces/{w}/adminViewGrants/{uid}_{kind}`. This callable is the only
// writer of that doc, and it writes the audit entry FIRST, so access never
// exists without its record. One grant covers one kind in one workspace for
// `ADMIN_VIEW_TTL_MS`; opening again later is a new, separately logged grant.
// ponytail: per workspace + kind, not per item, because the admin tables are
// list queries and a rule can only vouch for a list through a fixed doc. Go
// per-item (callable-served rows) if the audit needs to name each chat.

interface StartAdminViewResponse {
  kind: AdminViewKind
  /** Epoch ms; the client drops back to its normal view at this time. */
  expiresAt: number
}

export const startAdminView = defineCallable({
  name: "startAdminView",
  auth: "verified",
  appCheck: true,
  input: z.object({
    teamId: z.string().min(1),
    workspaceId: z.string().min(1),
    kind: z.enum(ADMIN_VIEW_KINDS),
  }),
  handler: async ({
    auth,
    input,
    request,
  }): Promise<StartAdminViewResponse> => {
    const { teamId, workspaceId, kind } = input
    const role = await getMembershipRole(teamId, auth.uid)
    if (!isAdminRole(role)) {
      throw new HttpsError(
        "permission-denied",
        "Only a team admin can view private items."
      )
    }
    const participation = await resolveParticipation(
      teamId,
      workspaceId,
      auth.uid
    )
    if (participation.excluded) {
      throw new HttpsError(
        "permission-denied",
        "You are not a member of this workspace."
      )
    }

    const expiresAt = adminViewExpiry(Date.now())
    await logEvent({
      teamId,
      workspaceId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "admin.private_view.start",
      resource: { type: "workspace", id: workspaceId },
      context: buildContext(request),
      changes: {
        fields: ["kind", "expiresAt"],
        after: { kind, expiresAt: new Date(expiresAt).toISOString() },
      },
    })
    await db
      .doc(
        `teams/${teamId}/workspaces/${workspaceId}/adminViewGrants/${adminViewGrantId(auth.uid, kind)}`
      )
      .set({
        uid: auth.uid,
        kind,
        grantedAt: FieldValue.serverTimestamp(),
        expiresAt: Timestamp.fromMillis(expiresAt),
      })
    return { kind, expiresAt }
  },
})
