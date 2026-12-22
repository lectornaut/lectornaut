import type { DocumentReference } from "firebase-admin/firestore"
import { FieldValue, Timestamp } from "firebase-admin/firestore"
import * as logger from "firebase-functions/logger"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import { onSchedule } from "firebase-functions/v2/scheduler"
import { assertAuthenticated } from "./auth.js"
import { COST_BUDGET } from "./costBudget.js"
import { db } from "./firebase.js"
import { can } from "./permissions.js"
import { CALLABLE_OPTS, SCHEDULED_OPTS } from "./runtimeConfig.js"
import {
  Capabilities,
  IMembershipRole,
  isMembershipRole,
  WorkspaceNodeScope,
} from "./types.js"
import { generateRandomString } from "./utilities.js"
import { assertNotExcluded, resolveParticipation } from "./workspaceRoles.js"

const JOIN_TOKEN_TTL_MS = 10 * 60 * 1000
const STALE_SIGNAL_MAX_AGE_MS = 30 * 60 * 1000 // 30 minutes - signals are cleaned by clients, this is fallback
const STALE_PEER_MAX_AGE_MS = 10 * 60 * 1000 // 10 minutes - accounts for missed heartbeats
const CLEANUP_BATCH_SIZE = COST_BUDGET.MAX_BATCH_SIZE

type CollabRole = "editor" | "viewer"
type SignalType = "offer" | "answer" | "ice"

interface RoomContext {
  contentId: string
  teamId: string
  workspaceId: string
  scope: WorkspaceNodeScope
  roomRef: DocumentReference
}

interface PeerSession {
  peerId: string
  userId: string
  joinToken: string
  tokenExpiresAt: number
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new HttpsError("invalid-argument", `${field} must be a string.`)
  }

  const trimmed = value.trim()
  if (!trimmed.length) {
    throw new HttpsError(
      "invalid-argument",
      `${field} must be a non-empty string.`
    )
  }

  return trimmed
}

function assertStringArray(
  value: unknown,
  field: string,
  options: { maxLength: number }
): string[] {
  if (!Array.isArray(value)) {
    throw new HttpsError("invalid-argument", `${field} must be an array.`)
  }

  if (!value.length) {
    return []
  }

  if (value.length > options.maxLength) {
    throw new HttpsError(
      "invalid-argument",
      `${field} cannot contain more than ${options.maxLength} items.`
    )
  }

  return value.map((entry, index) => {
    return assertString(entry, `${field}[${index}]`)
  })
}

function sanitizeDisplayName(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    return fallback
  }

  const normalized = value.trim()
  if (!normalized.length) {
    return fallback
  }

  return normalized.slice(0, 80)
}

function sanitizeColor(value: unknown): string {
  const fallback = "#6366f1"
  if (typeof value !== "string") {
    return fallback
  }

  const normalized = value.trim()
  return /^#[0-9a-fA-F]{6}$/.test(normalized) ? normalized : fallback
}

function assertSignalType(value: unknown): SignalType {
  if (value !== "offer" && value !== "answer" && value !== "ice") {
    throw new HttpsError(
      "invalid-argument",
      "type must be one of offer, answer, ice."
    )
  }

  return value
}

function assertWorkspaceNodeScope(value: unknown): WorkspaceNodeScope {
  if (value !== "code" && value !== "write") {
    throw new HttpsError(
      "invalid-argument",
      "scope must be either code or write."
    )
  }

  return value
}

function mintJoinToken(): string {
  return `${Date.now().toString(36)}.${generateRandomString()}`
}

async function ensureContentExists(
  contentId: string,
  teamId: string,
  workspaceId: string,
  scope: WorkspaceNodeScope
): Promise<void> {
  const contentRef = db.doc(
    `teams/${teamId}/workspaces/${workspaceId}/${scope}/${contentId}`
  )

  const contentSnap = await contentRef.get()
  if (!contentSnap.exists) {
    throw new HttpsError("not-found", "Content document not found.")
  }
}

async function resolveRole(
  userId: string,
  teamId: string
): Promise<IMembershipRole> {
  const teamMemberRef = db.doc(`teams/${teamId}/memberships/${userId}`)
  const teamMemberSnap = await teamMemberRef.get()

  if (!teamMemberSnap.exists) {
    throw new HttpsError("permission-denied", "You are not a team member.")
  }

  const role = teamMemberSnap.data()?.role
  if (!isMembershipRole(role)) {
    throw new HttpsError(
      "permission-denied",
      "Membership role is missing or invalid."
    )
  }

  return role
}

async function resolveCollabRole(
  userId: string,
  teamId: string,
  workspaceId: string,
  role: IMembershipRole
): Promise<CollabRole> {
  // Honor a per-workspace role override (elevate-only): a member granted
  // content rights in THIS workspace edits live here even if their team role
  // alone wouldn't allow it. `can` combines the two via `effectiveRole`.
  const participation = await resolveParticipation(teamId, workspaceId, userId)
  // An excluded principal is a non-member of this workspace — reject the join
  // outright (preserving the old throwing resolver's behavior) rather than
  // silently downgrading to a viewer.
  if (participation.excluded) {
    throw new HttpsError(
      "permission-denied",
      "You are not a member of this workspace."
    )
  }
  return can(userId, Capabilities.MANAGE_WORKSPACE_CONTENT, {
    scope: "workspace",
    teamRole: role,
    workspaceRole: participation.role,
  })
    ? "editor"
    : "viewer"
}

function assertCanViewWorkspace(userId: string, role: IMembershipRole): void {
  const allowed = can(userId, Capabilities.READ_WORKSPACE, {
    scope: "workspace",
    teamRole: role,
  })

  if (!allowed) {
    throw new HttpsError(
      "permission-denied",
      "You do not have permission to this workspace."
    )
  }
}

async function getRoomContext(contentId: string): Promise<RoomContext> {
  const roomRef = db.doc(`signaling/${contentId}`)
  const roomSnap = await roomRef.get()

  if (!roomSnap.exists) {
    throw new HttpsError(
      "failed-precondition",
      "Collaboration room not initialized. Call joinCollabRoom first."
    )
  }

  const data = roomSnap.data() as {
    teamId?: unknown
    workspaceId?: unknown
    contentId?: unknown
    scope?: unknown
  }

  if (
    typeof data.teamId !== "string" ||
    typeof data.workspaceId !== "string" ||
    typeof data.contentId !== "string" ||
    (data.scope !== "code" && data.scope !== "write")
  ) {
    throw new HttpsError(
      "failed-precondition",
      "Collaboration room metadata is invalid."
    )
  }

  return {
    roomRef,
    contentId: data.contentId,
    teamId: data.teamId,
    workspaceId: data.workspaceId,
    scope: data.scope,
  }
}

async function getPeerSession(
  contentId: string,
  peerId: string
): Promise<{
  peerRef: DocumentReference
  data: PeerSession
}> {
  const peerRef = db.doc(`signaling/${contentId}/peers/${peerId}`)
  const peerSnap = await peerRef.get()

  if (!peerSnap.exists) {
    throw new HttpsError("not-found", "Peer does not exist.")
  }

  const data = peerSnap.data() as Partial<PeerSession>
  if (
    typeof data.peerId !== "string" ||
    typeof data.userId !== "string" ||
    typeof data.joinToken !== "string" ||
    typeof data.tokenExpiresAt !== "number"
  ) {
    throw new HttpsError("failed-precondition", "Peer session is invalid.")
  }

  return {
    peerRef,
    data: {
      peerId: data.peerId,
      userId: data.userId,
      joinToken: data.joinToken,
      tokenExpiresAt: data.tokenExpiresAt,
    },
  }
}

function assertPeerOwnership(
  peer: PeerSession,
  uid: string,
  joinToken: string,
  options: { requireUnexpiredToken: boolean }
): void {
  if (peer.userId !== uid) {
    throw new HttpsError(
      "permission-denied",
      "You can only use your own peer session."
    )
  }

  if (peer.joinToken !== joinToken) {
    throw new HttpsError("permission-denied", "Invalid join token.")
  }

  if (options.requireUnexpiredToken && peer.tokenExpiresAt < Date.now()) {
    throw new HttpsError(
      "permission-denied",
      "Join token expired. Rejoin the collaboration room."
    )
  }
}

function normalizeSignalPayloadValue(value: unknown): unknown | undefined {
  if (
    value == null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value
  }

  if (Array.isArray(value)) {
    return value
      .map((entry) => normalizeSignalPayloadValue(entry))
      .filter((entry) => entry !== undefined)
  }

  if (typeof value === "object") {
    const normalized: Record<string, unknown> = {}

    Object.entries(value).forEach(([key, entry]) => {
      const nextValue = normalizeSignalPayloadValue(entry)
      if (nextValue !== undefined) {
        normalized[key] = nextValue
      }
    })

    return normalized
  }

  return undefined
}

function normalizeSignalPayload(payload: unknown): unknown {
  return normalizeSignalPayloadValue(payload) ?? null
}

async function cleanupCollectionGroup(
  collectionId: "signals" | "peers",
  field: "createdAt" | "lastSeenAt",
  maxAgeMs: number
): Promise<number> {
  const cutoff = Timestamp.fromMillis(Date.now() - maxAgeMs)
  let totalDeleted = 0

  while (true) {
    const snapshot = await db
      .collectionGroup(collectionId)
      .where(field, "<", cutoff)
      .limit(CLEANUP_BATCH_SIZE)
      .get()

    if (snapshot.empty) {
      break
    }

    const batch = db.batch()
    snapshot.docs.forEach((docSnap) => {
      batch.delete(docSnap.ref)
    })

    await batch.commit()
    totalDeleted += snapshot.size

    if (snapshot.size < CLEANUP_BATCH_SIZE) {
      break
    }
  }

  return totalDeleted
}

export const joinCollabRoom = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const teamId = assertString(request.data?.teamId, "teamId")
  const workspaceId = assertString(request.data?.workspaceId, "workspaceId")
  const scope = assertWorkspaceNodeScope(request.data?.scope)

  await ensureContentExists(contentId, teamId, workspaceId, scope)

  const membershipRole = await resolveRole(request.auth.uid, teamId)
  assertCanViewWorkspace(request.auth.uid, membershipRole)

  const role = await resolveCollabRole(
    request.auth.uid,
    teamId,
    workspaceId,
    membershipRole
  )
  const joinToken = mintJoinToken()
  const expiresAt = Date.now() + JOIN_TOKEN_TTL_MS
  const displayName =
    request.auth.token.name ?? request.auth.token.email ?? request.auth.uid

  // Optimized: Only create room if it doesn't exist - avoids unnecessary writes
  const roomRef = db.doc(`signaling/${contentId}`)
  const roomSnap = await roomRef.get()

  if (!roomSnap.exists) {
    await roomRef.set({
      contentId,
      teamId,
      workspaceId,
      scope,
      createdAt: FieldValue.serverTimestamp(),
    })
  }

  return {
    role,
    teamId,
    workspaceId,
    scope,
    displayName,
    userId: request.auth.uid,
    joinToken,
    expiresAt,
  }
})

export const createPeer = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const peerId = assertString(request.data?.peerId, "peerId")
  const joinToken = assertString(request.data?.joinToken, "joinToken")

  const room = await getRoomContext(contentId)
  const membershipRole = await resolveRole(request.auth.uid, room.teamId)
  assertCanViewWorkspace(request.auth.uid, membershipRole)

  const role = await resolveCollabRole(
    request.auth.uid,
    room.teamId,
    room.workspaceId,
    membershipRole
  )
  const displayName = sanitizeDisplayName(
    request.data?.displayName,
    request.auth.token.name ?? request.auth.token.email ?? request.auth.uid
  )
  const color = sanitizeColor(request.data?.color)

  await room.roomRef
    .collection("peers")
    .doc(peerId)
    .set(
      {
        peerId,
        userId: request.auth.uid,
        displayName,
        color,
        role,
        joinToken,
        tokenExpiresAt: Date.now() + JOIN_TOKEN_TTL_MS,
        joinedAt: FieldValue.serverTimestamp(),
        lastSeenAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )

  return { ok: true }
})

export const heartbeatPeer = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const peerId = assertString(request.data?.peerId, "peerId")
  const joinToken = assertString(request.data?.joinToken, "joinToken")

  // Optimized: Only fetch peer session, skip room context and role check
  // Role was already validated at peer creation time, and peer ownership check
  // ensures this is the same authenticated user
  const peerSession = await getPeerSession(contentId, peerId)

  assertPeerOwnership(peerSession.data, request.auth.uid, joinToken, {
    requireUnexpiredToken: true,
  })

  await peerSession.peerRef.update({
    lastSeenAt: FieldValue.serverTimestamp(),
    tokenExpiresAt: Date.now() + JOIN_TOKEN_TTL_MS,
  })

  return { ok: true }
})

export const sendSignal = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const fromPeerId = assertString(request.data?.fromPeerId, "fromPeerId")
  const toPeerId = assertString(request.data?.toPeerId, "toPeerId")
  const joinToken = assertString(request.data?.joinToken, "joinToken")
  const type = assertSignalType(request.data?.type)

  const [room, fromPeer, toPeerSnap] = await Promise.all([
    getRoomContext(contentId),
    getPeerSession(contentId, fromPeerId),
    db.doc(`signaling/${contentId}/peers/${toPeerId}`).get(),
  ])
  const membershipRole = await resolveRole(request.auth.uid, room.teamId)

  assertCanViewWorkspace(request.auth.uid, membershipRole)

  assertPeerOwnership(fromPeer.data, request.auth.uid, joinToken, {
    requireUnexpiredToken: true,
  })

  if (!toPeerSnap.exists) {
    throw new HttpsError("not-found", "Target peer does not exist.")
  }

  try {
    await room.roomRef.collection("signals").add({
      fromPeerId,
      toPeerId,
      type,
      payload: normalizeSignalPayload(request.data?.payload),
      createdAt: FieldValue.serverTimestamp(),
    })
  } catch (error) {
    logger.error("[collab:sendSignal] Failed to persist signal", {
      contentId,
      fromPeerId,
      toPeerId,
      type,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : null,
    })

    throw new HttpsError("internal", "Unable to persist signaling payload.")
  }

  return { ok: true }
})

export const deletePeer = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const peerId = assertString(request.data?.peerId, "peerId")
  const joinToken = assertString(request.data?.joinToken, "joinToken")

  // Optimized: Only fetch peer session, skip room context and role check
  // Users can only delete their own peer sessions (verified by ownership check)
  const peerSession = await getPeerSession(contentId, peerId)

  assertPeerOwnership(peerSession.data, request.auth.uid, joinToken, {
    requireUnexpiredToken: false,
  })

  await peerSession.peerRef.delete()
  return { ok: true }
})

export const deleteSignal = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const signalId = assertString(request.data?.signalId, "signalId")

  const room = await getRoomContext(contentId)
  const membershipRole = await resolveRole(request.auth.uid, room.teamId)
  assertCanViewWorkspace(request.auth.uid, membershipRole)
  await assertNotExcluded(room.teamId, room.workspaceId, request.auth.uid)

  await room.roomRef.collection("signals").doc(signalId).delete()
  return { ok: true }
})

export const deleteSignals = onCall(CALLABLE_OPTS, async (request) => {
  assertAuthenticated(request)

  const contentId = assertString(request.data?.contentId, "contentId")
  const signalIds = assertStringArray(request.data?.signalIds, "signalIds", {
    maxLength: 100,
  })

  if (!signalIds.length) {
    return { ok: true }
  }

  const room = await getRoomContext(contentId)
  const membershipRole = await resolveRole(request.auth.uid, room.teamId)
  assertCanViewWorkspace(request.auth.uid, membershipRole)
  await assertNotExcluded(room.teamId, room.workspaceId, request.auth.uid)

  const batch = db.batch()
  signalIds.forEach((signalId) => {
    batch.delete(room.roomRef.collection("signals").doc(signalId))
  })
  await batch.commit()

  return { ok: true }
})

export const cleanupCollabSignaling = onSchedule(
  {
    schedule: "every 1 hours", // Reduced from 10 minutes - clients clean up signals, this is fallback
    ...SCHEDULED_OPTS,
  },
  async () => {
    const [signalsDeleted, peersDeleted] = await Promise.all([
      cleanupCollectionGroup("signals", "createdAt", STALE_SIGNAL_MAX_AGE_MS),
      cleanupCollectionGroup("peers", "lastSeenAt", STALE_PEER_MAX_AGE_MS),
    ])

    logger.info("[collab:cleanup] Deleted stale docs", {
      signalsDeleted,
      peersDeleted,
    })
  }
)
