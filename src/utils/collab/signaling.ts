import { firestore, functions } from "@/modules/firebase"
import type { WorkspaceNodeScope } from "@/types/nodes"
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  where,
  type Timestamp,
  type Unsubscribe,
} from "firebase/firestore"
import { httpsCallable } from "firebase/functions"

export type CollabRole = "editor" | "viewer"
export type SignalType = "offer" | "answer" | "ice"

export interface JoinCollabRoomRequest {
  contentId: string
  teamId: string
  workspaceId: string
  scope: WorkspaceNodeScope
}

export interface JoinCollabRoomResponse {
  role: CollabRole
  teamId: string
  workspaceId: string
  scope: WorkspaceNodeScope
  displayName: string
  userId: string
  joinToken: string
  expiresAt: number
}

export interface CreatePeerRequest {
  contentId: string
  peerId: string
  displayName: string
  color: string
  joinToken: string
}

export interface HeartbeatPeerRequest {
  contentId: string
  peerId: string
  joinToken: string
}

export interface SendSignalRequest {
  contentId: string
  fromPeerId: string
  toPeerId: string
  type: SignalType
  payload: unknown
  joinToken: string
}

export interface DeletePeerRequest {
  contentId: string
  peerId: string
  joinToken: string
}

export interface DeleteSignalRequest {
  contentId: string
  signalId: string
}

export interface DeleteSignalsRequest {
  contentId: string
  signalIds: string[]
}

export interface CollabPeer {
  peerId: string
  userId: string
  displayName: string
  color: string
  role: CollabRole
  joinedAt?: Timestamp
  lastSeenAt?: Timestamp
}

export interface CollabSignal {
  id: string
  fromPeerId: string
  toPeerId: string
  type: SignalType
  payload: unknown
  createdAt?: Timestamp
}

const joinCollabRoomCallable = httpsCallable<
  JoinCollabRoomRequest,
  JoinCollabRoomResponse
>(functions, "joinCollabRoom")

const createPeerCallable = httpsCallable<CreatePeerRequest, { ok: true }>(
  functions,
  "createPeer"
)

const heartbeatPeerCallable = httpsCallable<HeartbeatPeerRequest, { ok: true }>(
  functions,
  "heartbeatPeer"
)

const sendSignalCallable = httpsCallable<SendSignalRequest, { ok: true }>(
  functions,
  "sendSignal"
)

const deletePeerCallable = httpsCallable<DeletePeerRequest, { ok: true }>(
  functions,
  "deletePeer"
)

const deleteSignalCallable = httpsCallable<DeleteSignalRequest, { ok: true }>(
  functions,
  "deleteSignal"
)

const deleteSignalsCallable = httpsCallable<DeleteSignalsRequest, { ok: true }>(
  functions,
  "deleteSignals"
)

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

export async function joinCollabRoom(
  payload: JoinCollabRoomRequest
): Promise<JoinCollabRoomResponse> {
  const result = await joinCollabRoomCallable(payload)
  return result.data
}

export async function createPeer(payload: CreatePeerRequest): Promise<void> {
  await createPeerCallable(payload)
}

export async function heartbeatPeer(
  payload: HeartbeatPeerRequest
): Promise<void> {
  await heartbeatPeerCallable(payload)
}

export async function sendSignal(payload: SendSignalRequest): Promise<void> {
  await sendSignalCallable({
    ...payload,
    payload: normalizeSignalPayload(payload.payload),
  })
}

export async function deletePeer(payload: DeletePeerRequest): Promise<void> {
  await deletePeerCallable(payload)
}

export async function deleteSignal(
  payload: DeleteSignalRequest
): Promise<void> {
  await deleteSignalCallable(payload)
}

export async function deleteSignals(
  payload: DeleteSignalsRequest
): Promise<void> {
  await deleteSignalsCallable(payload)
}

export function subscribePeers(
  contentId: string,
  callback: (peers: CollabPeer[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const peersRef = collection(firestore, "signaling", contentId, "peers")

  return onSnapshot(
    peersRef,
    (snapshot) => {
      const peers: CollabPeer[] = []

      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data() as Partial<CollabPeer>
        if (
          typeof data.peerId !== "string" ||
          typeof data.userId !== "string" ||
          typeof data.displayName !== "string" ||
          typeof data.color !== "string" ||
          (data.role !== "editor" && data.role !== "viewer")
        ) {
          return
        }

        peers.push({
          peerId: data.peerId,
          userId: data.userId,
          displayName: data.displayName,
          color: data.color,
          role: data.role,
          joinedAt: data.joinedAt,
          lastSeenAt: data.lastSeenAt,
        })
      })

      callback(peers)
    },
    (error) => {
      onError?.(error as Error)
    }
  )
}

/**
 * Live agent edit relayed by the server for a doc's collab room. Written to
 * `signaling/{contentId}/agentRelay/state` (a single, server-overwritten doc)
 * whenever an agent edits the node's content. `seq` increments per edit so a
 * subscriber can tell a fresh edit from the baseline present when it joined.
 * `content` is the serialized new content — Tiptap JSON for `write`, raw text
 * for `code`.
 */
export interface AgentRelayState {
  scope: WorkspaceNodeScope
  content: string
  by: string
  byName: string
  seq: number
  updatedAt?: Timestamp
}

/** The number of the last agent edit made to a document; 0 when there is none. */
export async function loadAgentSeq(contentId: string): Promise<number> {
  const snap = await getDoc(
    doc(firestore, "signaling", contentId, "agentRelay", "state")
  )
  const seq: unknown = snap.get("seq")
  return typeof seq === "number" ? seq : 0
}

export function subscribeAgentRelay(
  contentId: string,
  callback: (state: AgentRelayState | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const relayRef = doc(firestore, "signaling", contentId, "agentRelay", "state")

  return onSnapshot(
    relayRef,
    (snap) => {
      const data = snap.exists()
        ? (snap.data() as Partial<AgentRelayState>)
        : null
      if (
        !data ||
        typeof data.content !== "string" ||
        typeof data.seq !== "number" ||
        (data.scope !== "code" && data.scope !== "write")
      ) {
        callback(null)
        return
      }

      callback({
        scope: data.scope,
        content: data.content,
        by: typeof data.by === "string" ? data.by : "",
        byName: typeof data.byName === "string" ? data.byName : "",
        seq: data.seq,
        updatedAt: data.updatedAt,
      })
    },
    (error) => {
      onError?.(error as Error)
    }
  )
}

export function subscribeIncomingSignals(
  contentId: string,
  toPeerId: string,
  onSignal: (signal: CollabSignal) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const signalsRef = collection(firestore, "signaling", contentId, "signals")

  const incomingSignalsQuery = query(
    signalsRef,
    where("toPeerId", "==", toPeerId)
  )

  return onSnapshot(
    incomingSignalsQuery,
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type !== "added") {
          return
        }

        const data = change.doc.data() as Partial<CollabSignal>
        if (
          typeof data.fromPeerId !== "string" ||
          typeof data.toPeerId !== "string" ||
          (data.type !== "offer" &&
            data.type !== "answer" &&
            data.type !== "ice")
        ) {
          return
        }

        onSignal({
          id: change.doc.id,
          fromPeerId: data.fromPeerId,
          toPeerId: data.toPeerId,
          type: data.type,
          payload: data.payload,
          createdAt: data.createdAt,
        })
      })
    },
    (error) => {
      onError?.(error as Error)
    }
  )
}
