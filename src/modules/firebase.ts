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
  persistentMultipleTabManager,
} from "firebase/firestore"
import { getFunctions } from "firebase/functions"
import { getStorage } from "firebase/storage"

// Silences the benign "Failed to obtain primary lease for action" log that
// Firestore's multi-tab persistence emits from secondary tabs. The SDK catches
// the underlying FAILED_PRECONDITION internally via `ignoreIfPrimaryLeaseLoss()`
// and transitions the tab to secondary mode — it never reaches app code. All
// other Firestore errors pass through untouched. Must run before any
// `firebase/firestore` SDK code executes.
//
// @firebase/logger calls `console.error("[<iso>]  @firebase/firestore:", msg)`
// — the prefix and the message are SEPARATE arguments — so the pattern is
// tested against every string argument joined, not just the first.
const LEASE_LOG_PATTERN =
  /@firebase\/firestore:.*Failed to obtain primary lease for action '[^']*'\.?/
const originalConsoleError = console.error.bind(console)
console.error = (...data: unknown[]): void => {
  const text = data.filter((d) => typeof d === "string").join(" ")
  if (LEASE_LOG_PATTERN.test(text)) return
  originalConsoleError(...data)
}

/**
 * Firebase Configuration and Initialization
 *
 * Exports initialized Firebase services (Auth, Firestore, Analytics, Functions, Storage).
 *
 * -- Offline stack overview --
 *
 * L0 Native: `persistentLocalCache` below gives you IndexedDB reads, an
 *    automatic offline write queue, and multi-tab coordination for free.
 *    Under multi-tab, the SDK emits a benign "Failed to obtain primary lease"
 *    error log that the filter above silences at the source.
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
// Tauri pop-out windows (`ask-*`) get a memory cache — their own connection
// with their own auth token. Every webview shares one IndexedDB origin, and
// under the multi-tab manager only the lease-holding "primary" client talks
// to the backend, with ITS token. A hidden/suspended pop-out holding that lease
// can't refresh its token, so on reconnect every window's listeners — acks,
// memberships, tabs — got permission-denied and sync stalled until a full
// relaunch. The main window stays the only persistent client, so it is always
// primary. ponytail: pop-outs lose offline cache; they're short-lived.
const isTauriPopout = isTauri.value && !isMainTauriWindow.value
export const firestore = initializeFirestore(firebaseApp, {
  localCache: isTauriPopout
    ? memoryLocalCache()
    : persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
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
