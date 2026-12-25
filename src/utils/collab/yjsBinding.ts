import { generateId } from "@/helpers/utilities"
import type { WorkspaceNodeScope } from "@/types/nodes"
import { colorFromUserId } from "@/utils/collab/colors"
import {
  createPeer,
  deletePeer,
  deleteSignals,
  heartbeatPeer,
  joinCollabRoom,
  loadAgentSeq,
  sendSignal,
  subscribeIncomingSignals,
  subscribePeers,
  type CollabPeer,
  type CollabRole,
  type JoinCollabRoomResponse,
  type SendSignalRequest,
} from "@/utils/collab/signaling"
import { createSnapshotManager, loadSnapshot } from "@/utils/collab/snapshots"
import { WebRtcMesh } from "@/utils/collab/webrtcMesh"
import {
  FirestoreErrorCodes,
  hasFirebaseErrorCode,
  isRetryableFirebaseError,
} from "@/utils/firebase/firebase-errors"
import { useEventListener } from "@vueuse/core"
import * as awarenessProtocol from "y-protocols/awareness"
import { Awareness } from "y-protocols/awareness"
import * as Y from "yjs"

const REMOTE_DOC_ORIGIN = Symbol("remote-doc")
const REMOTE_AWARENESS_ORIGIN = Symbol("remote-awareness")
const HEARTBEAT_INTERVAL_ACTIVE_MS = 30_000 // 30s for faster stale detection
const HEARTBEAT_INTERVAL_HIDDEN_MS = 60_000 // 60s when tab is hidden
// Peer staleness threshold for the applier election + mesh participation.
// Set to 3× the hidden-tab heartbeat interval so a tab that briefly drops a
// beat (network hiccup, GC pause) doesn't immediately get evicted, while a
// peer doc left behind by a closed browser session (no more heartbeats) is
// disqualified within ~3 minutes. Without this filter, a stale peer doc with
// a lexicographically smaller `peerId` than the current session permanently
// wins every applier election, blocking the agent relay from applying live.
const PEER_STALE_THRESHOLD_MS = 3 * HEARTBEAT_INTERVAL_HIDDEN_MS
const SIGNAL_DELETE_DEBOUNCE_MS = 500 // Faster cleanup
const SIGNAL_DELETE_MAX_BATCH_SIZE = 100 // Larger batches = fewer writes
const SIGNAL_SEND_MAX_ATTEMPTS = 3
const SIGNAL_SEND_RETRY_BASE_DELAY_MS = 100
const PEER_RECONNECT_BASE_DELAY_MS = 1_000
const PEER_RECONNECT_MAX_DELAY_MS = 30_000
const PEER_RECONNECT_JITTER_MS = 500

export interface CollabUser {
  uid: string
  displayName?: string | null
  photoURL?: string | null
}

export interface CreateYjsCollabOptions {
  contentId: string
  teamId: string
  workspaceId: string
  scope: WorkspaceNodeScope
  user: CollabUser
  /** Whether the open document differs from the saved file right now. */
  hasUnsavedEdits: () => boolean
  /** The last agent edit the open document includes. */
  agentSeq: () => number
}

export interface YjsCollabSession {
  role: CollabRole
  peerId: string
  awareness: Awareness
  ydoc: Y.Doc
  /** Whether a snapshot was loaded from persistence */
  hasSnapshot: boolean
  /** Whether that snapshot held edits that were never saved to the file */
  hadUnsavedEdits: boolean
  /** The last agent edit it opened with, or `null` if that couldn't be read */
  openedAgentSeq: number | null
  /** Notify the snapshot manager that the document has changed */
  scheduleSave: () => void
  /** Persist a scheduled save now instead of after the debounce */
  flushSave: () => Promise<void>
  /**
   * Whether THIS client is the elected applier for server-relayed agent
   * edits — the editor peer with the lowest peerId currently in the room.
   * A single elected applier avoids two clients both replacing the document
   * (which would duplicate content under Yjs's merge). Viewers never apply.
   */
  isAgentApplier: () => boolean
  destroy: () => Promise<void>
}

export async function createYjsCollab(
  options: CreateYjsCollabOptions
): Promise<YjsCollabSession> {
  const peerId = generateId()

  const join = await joinCollabRoom({
    contentId: options.contentId,
    teamId: options.teamId,
    workspaceId: options.workspaceId,
    scope: options.scope,
  })

  const ydoc = new Y.Doc()
  let hasSnapshot = false
  let hadUnsavedEdits = false
  let openedAgentSeq: number | null = null

  try {
    const [snapshot, agentSeq] = await Promise.all([
      loadSnapshot(options.contentId),
      loadAgentSeq(options.contentId),
    ])
    // The draft knows what it includes; without one, the file is current.
    openedAgentSeq = snapshot?.agentSeq ?? agentSeq
    if (snapshot) {
      Y.applyUpdate(ydoc, snapshot.update)
      hasSnapshot = true
      hadUnsavedEdits = snapshot.hasUnsavedEdits
    }
  } catch (error) {
    console.error("[collab] Failed to load snapshot", error)
  }

  const awareness = new Awareness(ydoc)
  const localColor = colorFromUserId(options.user.uid)
  const localName = resolveDisplayName(join, options.user)

  awareness.setLocalState({
    peerId,
    user: {
      userId: options.user.uid,
      name: localName,
      photoURL: options.user.photoURL ?? null,
      color: localColor,
      role: join.role,
    },
  })

  const snapshotManager = createSnapshotManager({
    contentId: options.contentId,
    teamId: join.teamId,
    workspaceId: join.workspaceId,
    ydoc,
    userId: options.user.uid,
    enabled: join.role === "editor",
    hasUnsavedEdits: options.hasUnsavedEdits,
    agentSeq: options.agentSeq,
    isSaver: () => isSnapshotSaver(),
  })

  let mesh: WebRtcMesh | null = null
  let isDestroyed = false

  const pendingSignalDeleteIds = new Set<string>()
  let signalDeleteTimer: ReturnType<typeof setTimeout> | null = null
  const knownPeerIds = new Set<string>()
  // Editor peerIds currently in the room (from the peers feed). Drives the
  // agent-edit applier election below.
  let latestEditorPeerIds: string[] = []
  // Every other live editor tab, NOT deduplicated by user (unlike the applier
  // election): each tab holds its own copy of the document.
  let otherEditorPeerIds: string[] = []
  const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const reconnectAttempts = new Map<string, number>()

  const clearReconnectTimer = (targetPeerId: string) => {
    const timer = reconnectTimers.get(targetPeerId)
    if (timer) {
      clearTimeout(timer)
      reconnectTimers.delete(targetPeerId)
    }
    reconnectAttempts.delete(targetPeerId)
  }

  const calculateReconnectDelay = (targetPeerId: string): number => {
    const attempts = reconnectAttempts.get(targetPeerId) ?? 0
    const exponentialDelay = Math.min(
      PEER_RECONNECT_BASE_DELAY_MS * Math.pow(2, attempts),
      PEER_RECONNECT_MAX_DELAY_MS
    )
    // Add jitter to prevent thundering herd
    const jitter = Math.random() * PEER_RECONNECT_JITTER_MS
    return exponentialDelay + jitter
  }

  const schedulePeerReconnect = (targetPeerId: string) => {
    if (
      isDestroyed ||
      !knownPeerIds.has(targetPeerId) ||
      reconnectTimers.has(targetPeerId)
    ) {
      return
    }

    const delay = calculateReconnectDelay(targetPeerId)
    reconnectAttempts.set(
      targetPeerId,
      (reconnectAttempts.get(targetPeerId) ?? 0) + 1
    )

    const timer = setTimeout(() => {
      reconnectTimers.delete(targetPeerId)

      if (isDestroyed || !knownPeerIds.has(targetPeerId)) {
        reconnectAttempts.delete(targetPeerId)
        return
      }

      mesh?.ensurePeer(targetPeerId)
    }, delay)

    reconnectTimers.set(targetPeerId, timer)
  }

  mesh = new WebRtcMesh({
    myPeerId: peerId,
    sendSignal: async (toPeerId, type, payload) => {
      await sendSignalWithRetry({
        contentId: options.contentId,
        fromPeerId: peerId,
        toPeerId,
        type,
        payload,
        joinToken: join.joinToken,
      })
    },
    onYUpdate: (update) => {
      Y.applyUpdate(ydoc, update, REMOTE_DOC_ORIGIN)
    },
    onAwarenessUpdate: (update) => {
      awarenessProtocol.applyAwarenessUpdate(
        awareness,
        update,
        REMOTE_AWARENESS_ORIGIN
      )
    },
    onPeerConnected: (connectedPeerId) => {
      if (!mesh) {
        return
      }

      clearReconnectTimer(connectedPeerId)
      mesh.sendYUpdate(Y.encodeStateAsUpdate(ydoc), connectedPeerId)

      const currentClients = [...awareness.getStates().keys()]
      if (!currentClients.length) {
        return
      }

      const encodedAwareness = awarenessProtocol.encodeAwarenessUpdate(
        awareness,
        currentClients
      )
      mesh.sendAwareness(encodedAwareness, connectedPeerId)
    },
    onPeerDisconnected: (disconnectedPeerId) => {
      schedulePeerReconnect(disconnectedPeerId)
    },
  })

  await createPeer({
    contentId: options.contentId,
    peerId,
    displayName: localName,
    color: localColor,
    joinToken: join.joinToken,
  })

  const flushSignalDeletes = async () => {
    while (pendingSignalDeleteIds.size) {
      const signalIds = [...pendingSignalDeleteIds].slice(
        0,
        SIGNAL_DELETE_MAX_BATCH_SIZE
      )

      signalIds.forEach((signalId) => {
        pendingSignalDeleteIds.delete(signalId)
      })

      try {
        await deleteSignals({
          contentId: options.contentId,
          signalIds,
        })
      } catch (error) {
        signalIds.forEach((signalId) => {
          pendingSignalDeleteIds.add(signalId)
        })
        console.error("[collab] Failed to delete signals", error)
        break
      }
    }

    if (!isDestroyed && pendingSignalDeleteIds.size) {
      scheduleSignalDeleteFlush()
    }
  }

  const scheduleSignalDeleteFlush = () => {
    if (signalDeleteTimer !== null || !pendingSignalDeleteIds.size) {
      return
    }

    signalDeleteTimer = setTimeout(() => {
      signalDeleteTimer = null
      void flushSignalDeletes()
    }, SIGNAL_DELETE_DEBOUNCE_MS)
  }

  const queueSignalDelete = (signalId: string) => {
    pendingSignalDeleteIds.add(signalId)

    if (pendingSignalDeleteIds.size >= SIGNAL_DELETE_MAX_BATCH_SIZE) {
      if (signalDeleteTimer !== null) {
        clearTimeout(signalDeleteTimer)
        signalDeleteTimer = null
      }
      void flushSignalDeletes()
      return
    }

    scheduleSignalDeleteFlush()
  }

  const sendHeartbeat = () => {
    void heartbeatPeer({
      contentId: options.contentId,
      peerId,
      joinToken: join.joinToken,
    }).catch((error) => {
      console.error("[collab] Failed to heartbeat peer", error)
    })
  }

  let heartbeatTimer: number | null = null

  const restartHeartbeatTimer = () => {
    if (typeof window === "undefined") {
      return
    }

    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer)
    }

    const intervalMs = document.hidden
      ? HEARTBEAT_INTERVAL_HIDDEN_MS
      : HEARTBEAT_INTERVAL_ACTIVE_MS

    heartbeatTimer = window.setInterval(() => {
      sendHeartbeat()
    }, intervalMs)
  }

  const handleVisibilityChange = () => {
    if (isDestroyed) {
      return
    }

    restartHeartbeatTimer()
  }

  if (typeof window !== "undefined") {
    sendHeartbeat() // Send first heartbeat immediately so peers see us right away
    restartHeartbeatTimer()
  }
  const stopVisibilityChange =
    typeof document !== "undefined"
      ? useEventListener(document, "visibilitychange", handleVisibilityChange)
      : undefined

  const unsubscribePeers = subscribePeers(
    options.contentId,
    (peers) => {
      // Resolve peer state in a single pass:
      //
      //   1. Staleness filter — a doc whose `lastSeenAt` is older than
      //      `PEER_STALE_THRESHOLD_MS` is a leftover from a closed
      //      browser/tab; including it lets a ghost permanently outrank
      //      live editors in the lex-smallest-peerId election. Self and
      //      missing-`lastSeenAt` peers are treated as live (defensive
      //      against the join → first-heartbeat window).
      //
      //   2. Applier-election dedup by `userId` — one user gets one
      //      vote (their freshest tab). Handles the orphan case the
      //      staleness filter alone can't: a peer doc left behind by a
      //      session-creation race whose heartbeat is still recent.
      //      Self uses `+Infinity` freshness so its slot can't be lost
      //      before its own first heartbeat lands; non-self with no
      //      timestamp uses `0` so it can't beat an established peer.
      //
      //   3. Mesh participation deliberately uses ALL non-self live
      //      peers, NOT the deduped set: multiple tabs from the same
      //      user are legitimately distinct mesh peers and need to sync
      //      between themselves. Only the election cares about
      //      "exactly one per user."
      const staleBefore = Date.now() - PEER_STALE_THRESHOLD_MS
      const electionByUser = new Map<string, CollabPeer>()
      const electionFreshness = new Map<string, number>()
      const currentPeerIds = new Set<string>()
      const nextOtherEditorPeerIds: string[] = []

      for (const peer of peers) {
        const isSelf = peer.peerId === peerId
        const lastSeenMs = peer.lastSeenAt?.toMillis?.() ?? null

        if (!isSelf && lastSeenMs !== null && lastSeenMs < staleBefore) {
          continue
        }
        if (!isSelf) {
          currentPeerIds.add(peer.peerId)
          if (peer.role === "editor") nextOtherEditorPeerIds.push(peer.peerId)
        }

        const freshness = isSelf ? Number.POSITIVE_INFINITY : (lastSeenMs ?? 0)
        const existingFreshness =
          electionFreshness.get(peer.userId) ?? Number.NEGATIVE_INFINITY
        if (freshness > existingFreshness) {
          electionByUser.set(peer.userId, peer)
          electionFreshness.set(peer.userId, freshness)
        }
      }

      const nextEditorPeerIds: string[] = []
      for (const peer of electionByUser.values()) {
        if (peer.role === "editor") nextEditorPeerIds.push(peer.peerId)
      }
      latestEditorPeerIds = nextEditorPeerIds
      otherEditorPeerIds = nextOtherEditorPeerIds

      knownPeerIds.clear()
      currentPeerIds.forEach((currentPeerId) => {
        knownPeerIds.add(currentPeerId)
        mesh?.ensurePeer(currentPeerId)
      })

      mesh?.getPeerIds().forEach((existingPeerId) => {
        if (currentPeerIds.has(existingPeerId)) {
          return
        }
        clearReconnectTimer(existingPeerId)
        mesh?.removePeer(existingPeerId)
      })
    },
    (error) => {
      console.error("[collab] Failed to subscribe peers", error)
    }
  )

  const unsubscribeSignals = subscribeIncomingSignals(
    options.contentId,
    peerId,
    (signal) => {
      void mesh
        ?.handleSignal({
          fromPeerId: signal.fromPeerId,
          toPeerId: signal.toPeerId,
          type: signal.type,
          payload: signal.payload,
        })
        .catch((error) => {
          console.error("[collab] Failed to process signal", error)
        })
        .finally(() => {
          queueSignalDelete(signal.id)
        })
    },
    (error) => {
      console.error("[collab] Failed to subscribe signals", error)
    }
  )

  const handleYdocUpdate = (update: Uint8Array, origin: unknown) => {
    if (!mesh || join.role !== "editor") {
      return
    }

    // Peers' edits count too: the elected saver persists the whole room, and
    // whoever typed may close the document first.
    snapshotManager.scheduleSave()

    if (origin !== REMOTE_DOC_ORIGIN) {
      mesh.sendYUpdate(update)
    }
  }

  const handleAwarenessUpdate = (
    payload: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ) => {
    if (!mesh || origin === REMOTE_AWARENESS_ORIGIN) {
      return
    }

    const changedClients = [
      ...payload.added,
      ...payload.updated,
      ...payload.removed,
    ]
    if (!changedClients.length) {
      return
    }

    const encoded = awarenessProtocol.encodeAwarenessUpdate(
      awareness,
      changedClients
    )

    mesh.sendAwareness(encoded)
  }

  ydoc.on("update", handleYdocUpdate)
  awareness.on("update", handleAwarenessUpdate)

  const destroy = async () => {
    if (isDestroyed) {
      return
    }

    isDestroyed = true

    unsubscribeSignals()
    unsubscribePeers()

    if (heartbeatTimer !== null && typeof window !== "undefined") {
      window.clearInterval(heartbeatTimer)
    }
    stopVisibilityChange?.()

    if (signalDeleteTimer !== null) {
      clearTimeout(signalDeleteTimer)
      signalDeleteTimer = null
    }
    reconnectTimers.forEach((timer) => {
      clearTimeout(timer)
    })
    reconnectTimers.clear()
    reconnectAttempts.clear()
    knownPeerIds.clear()
    await flushSignalDeletes()

    ydoc.off("update", handleYdocUpdate)
    awareness.off("update", handleAwarenessUpdate)

    // Clear local awareness state before destroying mesh so the removal
    // update is broadcast to connected peers
    awareness.setLocalState(null)
    mesh?.destroy()

    await snapshotManager.destroy()

    try {
      await deletePeer({
        contentId: options.contentId,
        peerId,
        joinToken: join.joinToken,
      })
    } catch (error) {
      console.error("[collab] Failed to delete peer", error)
    }

    ydoc.destroy()
  }

  // Elect a single applier for server-relayed agent edits: the editor peer
  // with the lexicographically smallest peerId. Self is always considered (we
  // may not yet appear in the peers feed right after joining). Viewers never
  // apply — they can't write.
  const isAgentApplier = (): boolean => {
    if (join.role !== "editor") return false
    const candidates = latestEditorPeerIds.includes(peerId)
      ? latestEditorPeerIds
      : [...latestEditorPeerIds, peerId]
    if (candidates.length === 0) return true
    return candidates.reduce((min, id) => (id < min ? id : min)) === peerId
  }

  // Only ONE editor writes the snapshot, otherwise N editors each write the
  // full (~1MB) doc every debounce window. Elected among editors this client
  // can actually reach, so a crashed or unreachable peer never holds the job
  // while the edits here go unsaved.
  const isSnapshotSaver = (): boolean =>
    otherEditorPeerIds.every((id) => peerId < id || !mesh?.isConnected(id))

  return {
    role: join.role,
    peerId,
    awareness,
    ydoc,
    hasSnapshot,
    hadUnsavedEdits,
    openedAgentSeq,
    scheduleSave: () => snapshotManager.scheduleSave(),
    flushSave: () => snapshotManager.flush(),
    isAgentApplier,
    destroy,
  }
}

function resolveDisplayName(
  join: JoinCollabRoomResponse,
  user: CollabUser
): string {
  const fallback = user.displayName?.trim()
  if (typeof join.displayName === "string" && join.displayName.trim()) {
    return join.displayName.trim()
  }

  if (fallback?.length) {
    return fallback
  }

  return "Anonymous"
}

const sleep = (delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs)
  })

function isPeerGoneSignalError(error: unknown): boolean {
  return hasFirebaseErrorCode(error, FirestoreErrorCodes.NOT_FOUND)
}

async function sendSignalWithRetry(payload: SendSignalRequest): Promise<void> {
  let lastError: unknown = null

  for (let attempt = 1; attempt <= SIGNAL_SEND_MAX_ATTEMPTS; attempt += 1) {
    try {
      await sendSignal(payload)
      return
    } catch (error) {
      if (isPeerGoneSignalError(error)) {
        // Peer lists are eventually consistent. If either side has already
        // disconnected, treat the signal as stale and continue silently.
        return
      }

      if (!isRetryableFirebaseError(error)) {
        throw error
      }

      lastError = error
      if (attempt >= SIGNAL_SEND_MAX_ATTEMPTS) {
        break
      }

      const retryDelay =
        SIGNAL_SEND_RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1)
      await sleep(retryDelay)
    }
  }

  throw lastError ?? new Error("[collab] Failed to send signaling payload.")
}
