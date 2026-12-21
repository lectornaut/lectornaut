import { isMainTauriWindow, isTauri } from "@/composables/usePlatform"
import { getAnalytics } from "firebase/analytics"
import { initializeApp } from "firebase/app"
import {
  browserLocalPersistence,
  getAuth,
  onAuthStateChanged,
  setPersistence,
} from "firebase/auth"
import {
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentSingleTabManager,
} from "firebase/firestore"
import { getFunctions } from "firebase/functions"
import { getStorage } from "firebase/storage"

/**
 * Firebase Configuration and Initialization
 *
 * Exports initialized Firebase services (Auth, Firestore, Analytics, Functions, Storage).
 *
 * -- Offline stack overview --
 *
 * L0 Native: the Tauri main window gets `persistentLocalCache` (IndexedDB
 *    reads across launches); every other context gets `memoryLocalCache` —
 *    see the `firestore` export below for why. Write durability never depended
 *    on it: the L4 outbox lives in localStorage and replays on boot.
 *
 * On top of L0, four custom layers solve problems native persistence does not:
 *
 * L1 `firebase-cache.ts` (`getDocCached` / `getDocsCached`)
 *    Cache-first read — skips the network on cache hit. Use for DISPLAY reads
 *    where stale data is OK. DO NOT use for authorization, dedup, or
 *    precondition checks — use plain `getDoc`/`getDocs` instead.
 *
 * L2 `firebase-hydration.ts` (`readHydrationCache` / `writeHydrationCache`)
 *    Per-team localStorage seed for membership preferences only, so a team
 *    switch after the read cache gc'd paints instantly. Everything else
 *    cold-starts from the persisted TanStack cache (`queryPersister.ts`).
 *
 * L3 `firebase-mutation.ts` (`useRunWrite` / `runWrite`)
 *    The one optimistic-write seam: cache-based optimistic apply + rollback held
 *    against the live listener (`acquireOptimisticHold` in `firebase-query.ts`) over
 *    TanStack Query. `firebase-optimistic.ts` retains the shared cloud-sync
 *    telemetry (drives `SyncIndicator.vue`), pending-id sets, the collection
 *    merge helper, and `createDebouncedCloudSync`.
 *
 * L4 `firebase-sync-engine.ts` (`syncEngine.mutate` / `mutateSetDocument`) — custom mutation
 *    outbox with per-op server ACKs, `baseVersion` optimistic locking, and
 *    observable queue metrics for `SyncIndicator.vue`. Its pure scheduling and
 *    cross-tab merge logic lives in `firebase-sync-queue.ts`. Use for ALL
 *    writes; do NOT call `setDoc`/`updateDoc`/`deleteDoc` directly from stores.
 */
export const firebaseConfig = {
  apiKey: import.meta.env.VITE_API_KEY,
  authDomain: import.meta.env.VITE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_APP_ID,
  measurementId: import.meta.env.VITE_MEASUREMENT_ID,
}

export const firebaseApp = initializeApp(firebaseConfig)
export const analytics = getAnalytics(firebaseApp)
// ONE persistent client, ever: the Tauri main window. Everything else — Tauri
// pop-outs (`ask-*`) and every browser tab — gets a memory cache, i.e. its own
// backend connection with its own auth token.
//
// Never the multi-tab manager: there, only the lease-holding "primary" client
// talks to the backend and the rest read through it. A hidden/suspended
// primary keeps renewing its lease (Firestore never pre-empts a valid one) yet
// stops delivering — a pop-out with a stale token, or a backgrounded browser
// tab — and every OTHER window's listeners go silent: writes still ack via the
// callable, then the stale cache wins (workspace switches snapped back, tab
// strips reverted). Never single-tab persistence in the browser either: a
// throttled background tab's 5s lease lapses, a new tab takes it, and the old
// tab's Firestore queue is blocked for good when it wakes.
//
// The main window is the only IndexedDB client, so its lease is uncontested.
// ponytail: browser tabs cold-start from the TanStack persister
// (`queryPersister.ts`) instead of IndexedDB, and re-read on every load.
export const firestore = initializeFirestore(firebaseApp, {
  localCache:
    isTauri.value && isMainTauriWindow.value
      ? persistentLocalCache({ tabManager: persistentSingleTabManager({}) })
      : memoryLocalCache(),
})
export const auth = getAuth(firebaseApp)
export const functions = getFunctions(firebaseApp)
export const storage = getStorage(firebaseApp)

// Resolves once persistence has been applied AND Firebase has emitted its
// first auth state event. Awaiting this in `main.ts` before mounting prevents
// router guards from racing with session restoration (would otherwise redirect
// authenticated users to /enter on cold start / full reload).
export const authReady = setPersistence(auth, browserLocalPersistence).then(
  () =>
    new Promise<void>((resolve) => {
      const unsub = onAuthStateChanged(auth, () => {
        unsub()
        resolve()
      })
    })
)
