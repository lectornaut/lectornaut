/**
 * Connections — install/uninstall external-account apps and manage per-member
 * OAuth bindings (docs/connections-feature.prompt.md).
 *
 * Storage (all writes callable-only; rules deny client writes):
 *   teams/{teamId}/connections/{provider}                  — registration
 *   teams/{teamId}/connections/{provider}/bindings/{uid}   — link metadata
 *   teams/{teamId}/connections/{provider}/bindingSecrets/{uid} — OAuth tokens
 *     (NO client rules at all — tokens never leave functions)
 *
 * The capabilities an app contributes are ordinary docs in the unified
 * integrations collection with the reserved `source: "published"` and
 * `id == sourceKey` — agents/tools written here on install, archived on uninstall, and
 * from there they flow through every existing pipe (listDispatchable →
 * enabledBuiltInTools → pickChatTools; SettingsTools' enable axis). Workflow
 * templates use the existing team availability + workspace deployment model.
 *
 * OAuth flow: the client runs an authorization-code popup (web: redirect to
 * the `/connections/callback` SPA route; desktop: system-browser loopback)
 * and posts the one-time code to `completeConnectionBinding`; the exchange
 * happens HERE because only functions hold the client secret. Token refresh
 * is on-demand at tool-call time
 * (`resolveBindingAccessToken`), with `invalid_grant` flipping the binding to
 * `needs_reauth` (reconnect heals it).
 */

import {
  CONNECTION_RESOURCES,
  getConnectionResourceProvider,
  isConnectionOwned,
} from "@lectornaut/shared/connectionResources"
import { FieldValue } from "firebase-admin/firestore"
import * as logger from "firebase-functions/logger"
import { HttpsError } from "firebase-functions/v2/https"
import { AsyncLocalStorage } from "node:async_hooks"
import { z } from "zod"
import {
  connectionIntegrationDefinitions,
  connectionResourcePatch,
} from "./connectionResourcesCore.js"
import { getCatalogEntry } from "./integrationCatalog.js"
// Call-time-only use (lifecycle audit entries) — the direct audit ↔
// connections module cycle is init-safe: both edges are hoisted function
// declarations touched only inside handlers, same class as audit.ts's
// call-time use of cleanupMemberConnectionBindings (via memberCleanup.ts).
import { buildContext, logEvent } from "./audit.js"
import { assertAdminRole } from "./authGuards.js"
import { getMembershipRole } from "./bot.js"
import { getConnectionProviderSpec } from "./connectionProviders.js"
import {
  classifyGoogleTokenFailure,
  extractOauthError,
  isAllowedRedirectUri,
  isConnectionDisabled,
  isDeadGrantError,
  parseOauthTokenResponse,
  shouldRefreshAccessToken,
  type ParsedTokenResponse,
} from "./connectionsCore.js"
import { defineCallable } from "./defineCallable.js"
import { CONNECTION_PROVIDERS, type ConnectionProvider } from "./domain.js"
import { db } from "./firebase.js"
import {
  MAX_ACTIVE_PER_TYPE,
  integrationDocPath,
  invalidateIntegrationsCache,
} from "./integrations.js"
import { CONNECTION_OAUTH_SECRETS } from "./secrets.js"

// ─── Paths ───────────────────────────────────────────────────────────────────

const connectionDocPath = (teamId: string, provider: string): string =>
  `teams/${teamId}/connections/${provider}`
const bindingDocPath = (
  teamId: string,
  provider: string,
  uid: string
): string => `${connectionDocPath(teamId, provider)}/bindings/${uid}`
const bindingSecretDocPath = (
  teamId: string,
  provider: string,
  uid: string
): string => `${connectionDocPath(teamId, provider)}/bindingSecrets/${uid}`

// ─── OAuth endpoints (per-provider; substrate) ───────────────────────────────

/** GitHub's API requires a User-Agent on every request. */
const GITHUB_API_USER_AGENT = "lectornaut-connections"

interface OauthClientConfig {
  clientId: string
  clientSecret: string
}

/**
 * Read a provider's confidential OAuth client from the env vars its bound
 * secrets surface as. Bound secrets are visible only in functions that
 * DECLARE them (all the token-touching entry points spread
 * `CONNECTION_OAUTH_SECRETS`). Null = the running function forgot to bind a
 * pair — a config failure the caller reports without throwing.
 */
function readOauthClientConfig(
  provider: ConnectionProvider
): OauthClientConfig | null {
  const { clientIdEnvVar, clientSecretEnvVar } =
    getConnectionProviderSpec(provider).oauth
  const clientId = process.env[clientIdEnvVar]
  const clientSecret = process.env[clientSecretEnvVar]
  if (!clientId || !clientSecret) return null
  return { clientId, clientSecret }
}

/**
 * The web (SPA) OAuth callback the redirect flavor is allowed to exchange
 * against — derived from the request's own Origin header (the web client uses
 * `${window.location.origin}/connections/callback`, so the two match exactly).
 * Null when there's no usable Origin (non-browser callers; loopback/Tauri
 * doesn't need it). Zero config — works across dev/staging/prod automatically.
 */
function expectedWebCallback(request: { rawRequest?: unknown }): string | null {
  const headers = (
    request.rawRequest as { headers?: Record<string, unknown> } | undefined
  )?.headers
  const origin = headers?.origin
  return typeof origin === "string" && origin.length > 0
    ? `${origin}/connections/callback`
    : null
}

type TokenRequestResult =
  | { ok: true; parsed: ParsedTokenResponse }
  | {
      ok: false
      kind: "invalid_grant" | "transient" | "rejected"
      message: string
    }

async function postTokenRequest(
  tokenUrl: string,
  form: Record<string, string>
): Promise<TokenRequestResult> {
  let status = 0
  let body: unknown = null
  try {
    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        // GitHub's token endpoint returns form-encoded WITHOUT this; Google
        // returns JSON regardless, so always asking for JSON is safe.
        Accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
    })
    status = response.status
    body = await response.json().catch(() => null)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, kind: "transient", message }
  }
  if (status >= 200 && status < 300) {
    const parsed = parseOauthTokenResponse(body, Date.now())
    if (parsed) return { ok: true, parsed }
    // GitHub answers a bad code/refresh token with HTTP 200 + `{ error }` (no
    // access_token) — a logical failure inside a 2xx.
    const error = extractOauthError(body)
    return {
      ok: false,
      kind: isDeadGrantError(error) ? "invalid_grant" : "rejected",
      message: error
        ? `Token request failed (${error}).`
        : "Token endpoint returned an unusable body.",
    }
  }
  const kind = classifyGoogleTokenFailure(status, body)
  const detail = extractOauthError(body) ?? String(status)
  // Google's description is what tells a Testing-mode 7-day expiry ("Token
  // has been expired or revoked.") apart from other dead-grant causes.
  const description = (body as { error_description?: unknown } | null)
    ?.error_description
  return {
    ok: false,
    kind,
    message:
      `Token request failed (${detail})` +
      (typeof description === "string" ? `: ${description}` : "."),
  }
}

/**
 * Fetch the binding's identity label from a provider userinfo endpoint when
 * the token response carries no id_token (GitHub `GET /user` → login/email).
 * Best-effort: a null label just leaves the binding row unlabeled.
 */
async function fetchProviderIdentity(
  userInfoUrl: string,
  accessToken: string
): Promise<string | null> {
  try {
    const response = await fetch(userInfoUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": GITHUB_API_USER_AGENT,
      },
    })
    if (!response.ok) return null
    const body = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null
    if (!body) return null
    const email =
      typeof body.email === "string" && body.email.length > 0
        ? body.email
        : null
    const login =
      typeof body.login === "string" && body.login.length > 0
        ? body.login
        : null
    // Prefer the email; fall back to the @handle (GitHub email is often
    // private → null) so the row still reads "Connected as …".
    return email ?? login
  } catch (error) {
    logger.warn("[connections] identity fetch failed (ignored)", error)
    return null
  }
}

/** Best-effort token revocation — never throws, never blocks the caller.
 * Skipped when the provider has no revoke endpoint (GitHub). */
async function revokeTokenBestEffort(
  revokeUrl: string | null,
  token: string | null
): Promise<void> {
  if (!revokeUrl || !token) return
  try {
    await fetch(revokeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    logger.warn("[connections] token revocation failed (ignored)", error)
  }
}

// ─── Callable: installConnection ─────────────────────────────────────────────

const providerInputSchema = z.object({
  teamId: z.string().min(1),
  provider: z.enum(CONNECTION_PROVIDERS),
})

export const installConnection = defineCallable({
  name: "installConnection",
  auth: "verified",
  appCheck: true,
  input: providerInputSchema,
  handler: async ({ request, auth, input }) => {
    const { teamId, provider } = input
    const role = await assertAdminRole(teamId, auth.uid)
    const spec = getConnectionProviderSpec(provider)

    const connRef = db.doc(connectionDocPath(teamId, provider))
    const definitions = connectionIntegrationDefinitions(spec)
    const keys = definitions.map((r) => r.sourceKey)
    const workflowKeys = spec.workflows.map((w) => w.key)
    const allKeys = Object.values(CONNECTION_RESOURCES).flatMap((resources) => [
      ...connectionIntegrationDefinitions(resources).map((r) => r.sourceKey),
      ...resources.workflows.map((w) => w.key),
    ])
    const shadowsCatalog = [...keys, ...workflowKeys].some((key) =>
      (["agent", "tool", "workflow"] as const).some((type) =>
        getCatalogEntry(type, key)
      )
    )
    if (
      new Set(allKeys).size !== allKeys.length ||
      shadowsCatalog ||
      definitions.some(
        (r) =>
          !/^[a-zA-Z0-9_-]+$/.test(r.sourceKey) ||
          (r.type === "agent" && r.sourceKey.startsWith("_"))
      ) ||
      workflowKeys.some((key) => !/^[a-zA-Z0-9_-]+$/.test(key))
    ) {
      throw new HttpsError(
        "failed-precondition",
        "Connection resources contain duplicate, invalid or built-in keys."
      )
    }
    const resourceRefs = definitions.map((r) =>
      db.doc(integrationDocPath(teamId, r.sourceKey))
    )
    const availabilityRefs = workflowKeys.map((key) =>
      db.doc(`teams/${teamId}/availableWorkflows/${key}`)
    )
    await db.runTransaction(async (tx) => {
      const [connSnap, ...resourceSnaps] = await tx.getAll(
        connRef,
        ...resourceRefs,
        ...availabilityRefs
      )
      if ((connSnap.data()?.installedRevision ?? 0) > spec.revision) {
        throw new HttpsError(
          "failed-precondition",
          "A newer app revision is already installed. Reload and try again."
        )
      }
      const [existingIntegrations, availability, deployments] =
        await Promise.all([
          tx.get(db.collection(`teams/${teamId}/integrations`)),
          tx.get(db.collection(`teams/${teamId}/availableWorkflows`)),
          tx.get(db.collectionGroup("workflows").where("teamId", "==", teamId)),
        ])
      const patches = definitions.map((definition, index) => {
        try {
          return connectionResourcePatch(
            provider,
            definition,
            resourceSnaps[index]?.data()
          )
        } catch (error) {
          throw new HttpsError(
            "already-exists",
            error instanceof Error
              ? error.message
              : "Connection resource collision."
          )
        }
      })
      for (const type of ["agent", "tool"] as const) {
        const unrelatedActive = existingIntegrations.docs.filter(
          (doc) =>
            doc.data().type === type &&
            !doc.data().archivedAt &&
            !isConnectionOwned(doc.data(), provider)
        ).length
        if (
          unrelatedActive + definitions.filter((r) => r.type === type).length >
          MAX_ACTIVE_PER_TYPE[type]
        ) {
          throw new HttpsError(
            "resource-exhausted",
            `Too many active ${type} integrations.`
          )
        }
      }
      for (let index = 0; index < spec.workflows.length; index++) {
        const existing = resourceSnaps[definitions.length + index]?.data()
        if (existing && !isConnectionOwned(existing, provider)) {
          throw new HttpsError(
            "already-exists",
            "Workflow availability belongs to another source."
          )
        }
      }
      const now = FieldValue.serverTimestamp()
      tx.set(
        connRef,
        {
          provider,
          status: connSnap.data()?.status ?? "active",
          installedByUid: connSnap.data()?.installedByUid ?? auth.uid,
          scopes: spec.scopes,
          installedRevision: spec.revision,
          updatedAt: now,
          ...(connSnap.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      )
      patches.forEach((patch, index) => {
        tx.set(
          resourceRefs[index]!,
          {
            ...patch,
            updatedAt: now,
            ...(resourceSnaps[index]?.exists
              ? {}
              : { createdAt: now, createdByUid: auth.uid }),
          },
          { merge: true }
        )
      })
      spec.workflows.forEach((workflow, index) => {
        tx.set(
          availabilityRefs[index]!,
          {
            presetKey: workflow.key,
            source: "published",
            connectionProvider: provider,
            addedByUid: auth.uid,
            addedAt: now,
          },
          { merge: true }
        )
      })
      for (const doc of existingIntegrations.docs) {
        if (isConnectionOwned(doc.data(), provider) && !keys.includes(doc.id)) {
          tx.update(doc.ref, { archivedAt: now, updatedAt: now })
        }
      }
      for (const doc of availability.docs) {
        if (
          isConnectionOwned(doc.data(), provider) &&
          !workflowKeys.includes(doc.id)
        )
          tx.delete(doc.ref)
      }
      for (const doc of deployments.docs) {
        const data = doc.data()
        if (
          data.connectionProvider === provider &&
          !workflowKeys.includes(data.presetKey)
        ) {
          tx.update(doc.ref, {
            archivedAt: now,
            enabled: false,
            updatedAt: now,
            nextRunAt: FieldValue.delete(),
          })
        }
      }
      // Audited atomically with the install (covers reinstall too — that's
      // still an availability change worth a trail).
      await logEvent(
        {
          teamId,
          actor: {
            userId: auth.uid,
            email: auth.token.email ?? undefined,
            role,
          },
          action: "connection.install",
          resource: { type: "connection", id: provider, parentId: teamId },
          context: buildContext(request),
          changes: {
            fields: ["status", "scopes"],
            after: {
              status: connSnap.data()?.status ?? "active",
              scopes: spec.scopes,
            },
          },
        },
        { transaction: tx }
      )
    })
    invalidateIntegrationsCache(teamId)
    return { ok: true as const }
  },
})

// ─── Callable: uninstallConnection ───────────────────────────────────────────

export const uninstallConnection = defineCallable({
  name: "uninstallConnection",
  auth: "verified",
  appCheck: true,
  input: providerInputSchema,
  handler: async ({ request, auth, input }) => {
    const { teamId, provider } = input
    const role = await assertAdminRole(teamId, auth.uid)

    const connRef = db.doc(connectionDocPath(teamId, provider))
    const connSnap = await connRef.get()
    if (!connSnap.exists) {
      throw new HttpsError("not-found", "Connection not installed.")
    }

    // Revoke every binding's tokens at Google first (best-effort — a failed
    // revocation must not strand the uninstall; deleting our copies is the
    // part we control).
    const secretsSnap = await db
      .collection(`${connectionDocPath(teamId, provider)}/bindingSecrets`)
      .get()
    for (const doc of secretsSnap.docs) {
      await revokeGrantUnlessShared(teamId, provider, doc.id, doc.data())
    }

    const bindingsSnap = await db
      .collection(`${connectionDocPath(teamId, provider)}/bindings`)
      .get()
    await db.runTransaction(async (tx) => {
      // Read the registration too so a concurrent refresh/install retries rather
      // than leaving newly-contributed resources behind an uninstalled app.
      await tx.get(connRef)
      const [integrations, availability, deployments, secrets, bindings] =
        await Promise.all([
          tx.get(db.collection(`teams/${teamId}/integrations`)),
          tx.get(db.collection(`teams/${teamId}/availableWorkflows`)),
          tx.get(db.collectionGroup("workflows").where("teamId", "==", teamId)),
          tx.get(
            db.collection(
              `${connectionDocPath(teamId, provider)}/bindingSecrets`
            )
          ),
          tx.get(
            db.collection(`${connectionDocPath(teamId, provider)}/bindings`)
          ),
        ])
      for (const doc of secrets.docs) tx.delete(doc.ref)
      for (const doc of bindings.docs) tx.delete(doc.ref)
      tx.delete(connRef)
      const now = FieldValue.serverTimestamp()
      for (const doc of integrations.docs) {
        if (isConnectionOwned(doc.data(), provider))
          tx.update(doc.ref, { archivedAt: now, updatedAt: now })
      }
      for (const doc of availability.docs) {
        if (isConnectionOwned(doc.data(), provider)) tx.delete(doc.ref)
      }
      for (const doc of deployments.docs) {
        if (doc.data().connectionProvider === provider) {
          tx.update(doc.ref, {
            archivedAt: now,
            enabled: false,
            updatedAt: now,
            nextRunAt: FieldValue.delete(),
          })
        }
      }
    })
    invalidateIntegrationsCache(teamId)
    // Post-commit audit also records how many member grants were revoked.
    await logEvent({
      teamId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "connection.uninstall",
      resource: { type: "connection", id: provider, parentId: teamId },
      context: buildContext(request),
      changes: {
        fields: ["status", "bindings"],
        before: {
          status: connSnap.data()?.status ?? "active",
          bindings: bindingsSnap.size,
        },
      },
    })
    return { ok: true as const }
  },
})

// ─── Callable: setConnectionDisabled ─────────────────────────────────────────

/**
 * The Owner/Admin team-wide kill switch (Settings → Connections → info
 * dialog). Non-destructive pause — bindings, tokens, and the contributed
 * integration docs all stay intact — distinct from uninstall (removal).
 * Three server gates key on the flipped `status`:
 *   - tool registration: `listIntegrations` force-resolves the connection's
 *     published docs to `enabled: false`, so neither interactive chats nor
 *     headless workflow runs register the tools;
 *   - token minting: `resolveBindingAccessToken` returns `disabled` — the
 *     hard guarantee behind any registration race (5s integrations cache);
 *   - new connects: `completeConnectionBinding` rejects.
 * `removeConnectionBinding` deliberately stays open — members can always
 * pull their own credentials out, disabled or not.
 */
export const setConnectionDisabled = defineCallable({
  name: "setConnectionDisabled",
  auth: "verified",
  appCheck: true,
  input: providerInputSchema.extend({ disabled: z.boolean() }),
  handler: async ({ request, auth, input }) => {
    const { teamId, provider, disabled } = input
    const role = await assertAdminRole(teamId, auth.uid)

    const connRef = db.doc(connectionDocPath(teamId, provider))
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(connRef)
      if (!snap.exists) {
        throw new HttpsError("not-found", "Connection not installed.")
      }
      const prevStatus = isConnectionDisabled(snap.data())
        ? "disabled"
        : "active"
      const nextStatus = disabled ? "disabled" : "active"
      // No-op flip (double-click, stale UI): write nothing, log nothing — a
      // phantom "disabled" entry with no state change would pollute the trail.
      if (prevStatus === nextStatus) return
      const now = FieldValue.serverTimestamp()
      tx.set(
        connRef,
        {
          status: nextStatus,
          // Admin-tab provenance; cleared on re-enable so a later disable
          // never shows a stale actor/time pair.
          disabledAt: disabled ? now : null,
          disabledByUid: disabled ? auth.uid : null,
          updatedAt: now,
        },
        { merge: true }
      )
      // Audited atomically with the flip — the kill switch is the
      // governance action this trail exists for.
      await logEvent(
        {
          teamId,
          actor: {
            userId: auth.uid,
            email: auth.token.email ?? undefined,
            role,
          },
          action: disabled ? "connection.disable" : "connection.enable",
          resource: { type: "connection", id: provider, parentId: teamId },
          context: buildContext(request),
          changes: {
            fields: ["status"],
            before: { status: prevStatus },
            after: { status: nextStatus },
          },
        },
        { transaction: tx }
      )
    })
    // The dispatch gate reads connection status through the integrations
    // cache — drop it so the flip takes effect on the next turn, not in ≤5s.
    invalidateIntegrationsCache(teamId)
    return { ok: true as const }
  },
})

// ─── Callable: completeConnectionBinding ─────────────────────────────────────

export const completeConnectionBinding = defineCallable({
  name: "completeConnectionBinding",
  auth: "verified",
  appCheck: true,
  // Every provider's client pair — a function only sees a secret it declares,
  // and any provider's binding may be exchanged here.
  secrets: CONNECTION_OAUTH_SECRETS,
  input: providerInputSchema.extend({
    /** One-time authorization code from the OAuth popup/redirect. */
    code: z.string().min(1).max(2048),
    /**
     * The redirect URI used at authorization — desktop (Tauri) loopback OR
     * the web redirect flavor's SPA callback. Validated against the
     * loopback + configured-web allowlist in the handler.
     */
    redirectUri: z.string().min(1).max(300),
  }),
  handler: async ({ request, auth, input }) => {
    const { teamId, provider, code, redirectUri } = input
    // Member gate — any team member may bind their OWN account.
    const role = await getMembershipRole(teamId, auth.uid)
    const spec = getConnectionProviderSpec(provider)

    // The redirect_uri is client-supplied and echoed to the issuer's token
    // endpoint — accept only values we can vouch for (loopback or a
    // configured web callback). Loosening this to an open https match would
    // make it a foothold.
    if (!isAllowedRedirectUri(redirectUri, expectedWebCallback(request))) {
      logger.warn("[connections] redirect URI rejected", {
        provider,
        redirectUri,
      })
      throw new HttpsError("invalid-argument", "Unrecognized redirect URI.")
    }

    const connSnap = await db.doc(connectionDocPath(teamId, provider)).get()
    if (!connSnap.exists) {
      throw new HttpsError(
        "failed-precondition",
        "This app isn't installed for the team."
      )
    }
    // Kill switch: no NEW grants while an admin has the app paused. Existing
    // bindings are left alone (disconnect stays available; tokens just can't
    // be minted — see resolveBindingAccessToken).
    if (isConnectionDisabled(connSnap.data())) {
      throw new HttpsError(
        "failed-precondition",
        "This app is disabled for the team."
      )
    }

    const config = readOauthClientConfig(provider)
    if (!config) {
      throw new HttpsError(
        "failed-precondition",
        `The server's ${spec.name} OAuth client isn't configured.`
      )
    }

    const result = await postTokenRequest(spec.oauth.tokenUrl, {
      grant_type: "authorization_code",
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: redirectUri,
    })
    if (!result.ok) {
      logger.warn("[connections] code exchange failed", {
        teamId,
        provider,
        kind: result.kind,
        // The issuer's error token (e.g. redirect_uri_mismatch,
        // bad_verification_code) — turns a generic "rejected" into a diagnosis.
        detail: result.message,
        redirectUri,
      })
      // Surface the cause in the message (kind + issuer error code) — all of
      // it is actionable during setup (incorrect_client_credentials,
      // redirect_uri_mismatch, bad_verification_code, network) and none of it
      // is sensitive, so no need to make the admin dig through logs.
      throw new HttpsError(
        result.kind === "transient" ? "unavailable" : "invalid-argument",
        `Couldn't complete the ${spec.name} authorization [${result.kind}]: ` +
          `${result.message} Try connecting again.`
      )
    }

    // Identity: Google's email rides the id_token; GitHub returns none, so
    // fetch it from the userinfo endpoint (login fallback when email private).
    let email = result.parsed.email
    if (!email && spec.oauth.userInfoUrl) {
      email = await fetchProviderIdentity(
        spec.oauth.userInfoUrl,
        result.parsed.accessToken
      )
    }

    const secretRef = db.doc(bindingSecretDocPath(teamId, provider, auth.uid))
    // `prompt: "consent"` makes Google reissue the refresh token, but keep the
    // stored one as a fallback for the odd response that omits it. Providers
    // that issue no refresh token (GitHub) carry null.
    const existingSecret = (await secretRef.get()).data()
    const refreshToken =
      result.parsed.refreshToken ??
      (typeof existingSecret?.refreshToken === "string"
        ? existingSecret.refreshToken
        : null)
    if (spec.oauth.expectsRefreshToken && !refreshToken) {
      throw new HttpsError(
        "failed-precondition",
        `${spec.name} didn't issue a long-lived grant. Try connecting again.`
      )
    }

    const now = FieldValue.serverTimestamp()
    await db.runTransaction(async (tx) => {
      const current = await tx.get(db.doc(connectionDocPath(teamId, provider)))
      if (!current.exists || isConnectionDisabled(current.data())) {
        throw new HttpsError(
          "failed-precondition",
          `${spec.name} was removed or disabled during authorization. Install or enable it under Settings → Connections and try again.`
        )
      }
      tx.set(secretRef, {
        refreshToken,
        accessToken: result.parsed.accessToken,
        // Non-expiring providers store the far-future sentinel, so the token is
        // served directly and never routed into a refresh path it can't use.
        accessTokenExpiresAtMs: result.parsed.expiresAtMs,
        // Granted scopes ride on the secret doc too (not just the
        // member-visible binding doc) so `resolveBindingAccessToken` can hand
        // write tools the grant without a second read.
        scopes: result.parsed.scopes,
        updatedAt: now,
      })
      tx.set(
        db.doc(bindingDocPath(teamId, provider, auth.uid)),
        {
          status: "connected",
          ...(email ? { email } : {}),
          scopes: result.parsed.scopes,
          updatedAt: now,
          ...(existingSecret ? {} : { connectedAt: now }),
        },
        { merge: true }
      )
    })
    // Post-commit: an OAuth grant entering the system is the credential
    // event an audit trail is for. Reconnects/re-consents land here too —
    // each is a fresh grant. `after` mirrors the binding doc (email +
    // granted scopes), which members can already read.
    await logEvent({
      teamId,
      actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
      action: "connection.binding.create",
      resource: { type: "connection", id: provider, parentId: teamId },
      context: buildContext(request),
      changes: {
        fields: ["email", "scopes"],
        after: {
          email: email ?? null,
          scopes: result.parsed.scopes,
        },
      },
    })
    return { ok: true as const, email }
  },
})

// ─── Callable: removeConnectionBinding ───────────────────────────────────────

export const removeConnectionBinding = defineCallable({
  name: "removeConnectionBinding",
  auth: "verified",
  appCheck: true,
  input: providerInputSchema,
  handler: async ({ request, auth, input }) => {
    const { teamId, provider } = input
    // Members disconnect their OWN account only (path is keyed by auth.uid).
    const role = await getMembershipRole(teamId, auth.uid)

    // Read before the delete so the trail records WHICH account was
    // unlinked; a disconnect with no binding is a no-op worth no entry.
    const bindingSnap = await db
      .doc(bindingDocPath(teamId, provider, auth.uid))
      .get()
    await revokeAndDeleteBinding(teamId, provider, auth.uid)
    if (bindingSnap.exists) {
      const email = bindingSnap.data()?.email
      await logEvent({
        teamId,
        actor: { userId: auth.uid, email: auth.token.email ?? undefined, role },
        action: "connection.binding.delete",
        resource: { type: "connection", id: provider, parentId: teamId },
        context: buildContext(request),
        changes: {
          fields: ["email"],
          before: { email: typeof email === "string" ? email : null },
        },
      })
    }
    return { ok: true as const }
  },
})

// ─── Binding teardown (shared by self-disconnect + member-removal cascade) ──

/**
 * Revoke a member's grant at the provider, unless another of their bindings
 * still needs it. Google keeps ONE grant per (OAuth client, Google account), so
 * revoking Calendar's token would also cut off Gmail and Drive, in every team.
 * The last binding on an account revokes for all of them.
 */
async function revokeGrantUnlessShared(
  teamId: string,
  provider: ConnectionProvider,
  uid: string,
  secret: FirebaseFirestore.DocumentData | undefined
): Promise<void> {
  const { revokeUrl, clientIdEnvVar } =
    getConnectionProviderSpec(provider).oauth
  if (!revokeUrl || typeof secret?.refreshToken !== "string") return
  try {
    const memberships = await db
      .collectionGroup("memberships")
      .where("userId", "==", uid)
      .select()
      .get()
    // This team too: on removal the membership is already gone while the
    // member's other bindings are still being swept.
    const teamIds = new Set([teamId])
    for (const doc of memberships.docs) {
      const id = doc.ref.parent.parent?.id
      if (id) teamIds.add(id)
    }
    const siblings = CONNECTION_PROVIDERS.filter(
      (p) =>
        getConnectionProviderSpec(p).oauth.clientIdEnvVar === clientIdEnvVar
    )
    const ownPath = bindingDocPath(teamId, provider, uid)
    const [own, ...others] = await db.getAll(
      db.doc(ownPath),
      ...[...teamIds]
        .flatMap((id) => siblings.map((p) => bindingDocPath(id, p, uid)))
        .filter((path) => path !== ownPath)
        .map((path) => db.doc(path))
    )
    const email = own?.data()?.email
    const shared = others.some((other) => {
      const data = other.data()
      // An unknown account on either side might be the same one: keep it.
      return (
        data?.status === "connected" &&
        (!email || !data.email || data.email === email)
      )
    })
    if (shared) return
  } catch (error) {
    // Can't tell, so don't risk the user's other apps: our copy of the token
    // is deleted either way.
    logger.warn("[connections] shared-grant check failed, not revoked", error)
    return
  }
  await revokeTokenBestEffort(revokeUrl, secret.refreshToken)
}

/**
 * Revoke a member's grant at Google (best-effort) and delete both binding
 * docs for ONE provider. The deletes are the part we control and must land;
 * a failed revocation is logged and ignored (the token also dies with the
 * grant's natural expiry, and uninstall/disconnect retries it).
 */
async function revokeAndDeleteBinding(
  teamId: string,
  provider: ConnectionProvider,
  uid: string
): Promise<boolean> {
  const secretRef = db.doc(bindingSecretDocPath(teamId, provider, uid))
  const secretSnap = await secretRef.get()
  if (secretSnap.exists) {
    await revokeGrantUnlessShared(teamId, provider, uid, secretSnap.data())
  }
  const batch = db.batch()
  batch.delete(secretRef)
  batch.delete(db.doc(bindingDocPath(teamId, provider, uid)))
  await batch.commit()
  return secretSnap.exists
}

/**
 * Flip a binding to `needs_reauth` from a TOOL handler that saw a 401 from
 * the provider's API. The refresh path (where Google's `invalid_grant`
 * normally trips this) is never reached for non-expiring providers like
 * GitHub, so without this a revoked GitHub grant would read "connected"
 * forever. Best-effort: the tool's narratable failure matters more than the
 * flag write landing.
 */
export async function markBindingNeedsReauth(
  teamId: string,
  provider: ConnectionProvider,
  uid: string,
  expected?: { accessToken?: string; refreshToken?: string }
): Promise<void> {
  try {
    await db.runTransaction(async (tx) => {
      const binding = db.doc(bindingDocPath(teamId, provider, uid))
      const [snap, secret] = await tx.getAll(
        binding,
        db.doc(bindingSecretDocPath(teamId, provider, uid))
      )
      if (
        snap.exists &&
        (expected?.accessToken === undefined ||
          secret.data()?.accessToken === expected.accessToken) &&
        (expected?.refreshToken === undefined ||
          secret.data()?.refreshToken === expected.refreshToken)
      )
        tx.update(binding, {
          status: "needs_reauth",
          updatedAt: FieldValue.serverTimestamp(),
        })
    })
  } catch (error) {
    logger.warn("[connections] needs_reauth flag write failed", error)
  }
}

/**
 * Member-removal cascade (docs/connections-feature.prompt.md): tear down
 * every connection binding the departing member holds in this team — revoke
 * the Google grant and delete `bindings/{uid}` + `bindingSecrets/{uid}`
 * across all providers. Stored-token minimization + an honest
 * "N members connected" count; the workflow executor's live-membership gate
 * (`executeWorkflowRun`) already stops removed members from powering runs,
 * so this is hygiene, not the security boundary.
 *
 * Iterates the static `CONNECTION_PROVIDERS` list rather than reading the
 * connections collection: deletes on absent docs are no-ops, so this also
 * sweeps stragglers from providers uninstalled through any historical path.
 * NEVER throws — it runs as a post-transaction best-effort cascade alongside
 * `removeMemberFromWorkspaces`, and the membership removal must stand even
 * when Google or Firestore hiccups here.
 *
 * Deliberately NOT audit-logged per binding: the `membership.remove` entry
 * already records the removal that triggered this, and per-provider sweep
 * noise (mostly no-ops) would dilute the trail. Returns how many bindings
 * were actually removed so that entry can carry the count (memberCleanup.ts).
 */
export async function cleanupMemberConnectionBindings(
  teamId: string,
  uid: string
): Promise<number> {
  let removed = 0
  for (const provider of CONNECTION_PROVIDERS) {
    try {
      if (await revokeAndDeleteBinding(teamId, provider, uid)) removed += 1
    } catch (error) {
      logger.warn("[connections] member binding cleanup failed (ignored)", {
        teamId,
        provider,
        uid,
        error,
      })
    }
  }
  return removed
}

/**
 * Revoke every stored grant of a team at its provider before the team is
 * deleted: `recursiveDelete` would drop the tokens while they stay valid at
 * Google/GitHub. Best-effort per binding; never throws.
 */
export async function revokeTeamConnectionBindings(
  teamId: string
): Promise<number> {
  let removed = 0
  for (const provider of CONNECTION_PROVIDERS) {
    const secrets = await db
      .collection(`${connectionDocPath(teamId, provider)}/bindingSecrets`)
      .listDocuments()
      .catch(() => [])
    for (const secret of secrets) {
      try {
        if (await revokeAndDeleteBinding(teamId, provider, secret.id)) {
          removed += 1
        }
      } catch (error) {
        logger.warn("[connections] team binding revoke failed (ignored)", {
          teamId,
          provider,
          uid: secret.id,
          error,
        })
      }
    }
  }
  return removed
}

// ─── Tool-side token resolution ──────────────────────────────────────────────

export type BindingTokenResult =
  | {
      ok: true
      accessToken: string
      /**
       * Scopes Google actually granted on this binding. Write tools gate on
       * this via
       * `hasGrantedScope` and steer stale grants to reconnect.
       */
      grantedScopes: string[]
    }
  | {
      ok: false
      reason:
        | "not_installed"
        | "not_connected"
        | "needs_reauth"
        | "config"
        | "transient"
        | "disabled"
    }

/**
 * Resolve a fresh access token for (team, provider, member) — the seam the
 * connection tools call per invocation. Refreshes when the stored token is
 * stale; `invalid_grant` flips the binding to `needs_reauth` (and a later
 * successful reconnect heals it). NEVER throws — tool handlers must map the
 * failure reasons to narratable output (a throw would abort the whole turn).
 *
 * This seam is also the kill switch's HARD gate: every connection tool call
 * funnels through here for its token, so checking the connection doc's
 * `status` per invocation guarantees no token leaves while an admin has the
 * app disabled — even when a tool registered before the flip (registration
 * resolves through a 5s cache) or a future registration path forgets the
 * gate.
 */
export async function resolveBindingAccessToken(
  teamId: string,
  provider: ConnectionProvider,
  uid: string | undefined
): Promise<BindingTokenResult> {
  const result = await resolveBindingAccessTokenUnrecorded(
    teamId,
    provider,
    uid
  )
  // Inside runWithConnectionToolErrors: remember a dependency failure so the
  // turn can't end as a success. Transient blips stay narratable (retryable).
  const failures = connectionFailures.getStore()
  if (failures && !result.ok && result.reason !== "transient") {
    failures.message ??= connectionUnavailableMessage(provider, result.reason)
  }
  return result
}

async function resolveBindingAccessTokenUnrecorded(
  teamId: string,
  provider: ConnectionProvider,
  uid: string | undefined
): Promise<BindingTokenResult> {
  if (!uid) return { ok: false, reason: "not_connected" }

  const connRef = db.doc(connectionDocPath(teamId, provider))
  const secretRef = db.doc(bindingSecretDocPath(teamId, provider, uid))
  const bindingRef = db.doc(bindingDocPath(teamId, provider, uid))
  let connSnap, secretSnap, bindingSnap
  try {
    ;[connSnap, secretSnap, bindingSnap] = await Promise.all([
      connRef.get(),
      secretRef.get(),
      bindingRef.get(),
    ])
  } catch (error) {
    logger.warn("[connections] binding secret read failed", error)
    return { ok: false, reason: "transient" }
  }
  if (!connSnap.exists) return { ok: false, reason: "not_installed" }
  // Disabled outranks every other state: a missing binding on a disabled app
  // must say "disabled", not steer the user into a Connect that the server
  // would reject anyway.
  if (isConnectionDisabled(connSnap.data())) {
    return { ok: false, reason: "disabled" }
  }
  if (!secretSnap.exists || !bindingSnap.exists)
    return { ok: false, reason: "not_connected" }
  // A flagged binding skips the cached token and retries the refresh below:
  // a successful refresh heals it, `invalid_grant` keeps it flagged.
  const flagged = bindingSnap.data()?.status !== "connected"
  const secret = secretSnap.data() ?? {}
  const accessToken =
    typeof secret.accessToken === "string" ? secret.accessToken : null
  const refreshToken =
    typeof secret.refreshToken === "string" ? secret.refreshToken : null
  const expiresAtMs =
    typeof secret.accessTokenExpiresAtMs === "number"
      ? secret.accessTokenExpiresAtMs
      : null
  const storedScopes = Array.isArray(secret.scopes)
    ? (secret.scopes as unknown[]).filter(
        (s): s is string => typeof s === "string"
      )
    : []

  if (
    !flagged &&
    accessToken &&
    !shouldRefreshAccessToken(expiresAtMs, Date.now())
  ) {
    return { ok: true, accessToken, grantedScopes: storedScopes }
  }
  // Non-expiring providers (GitHub) only reach here when flagged: with no
  // refresh token, that (like any missing refresh token) is a dead grant.
  if (!refreshToken) return { ok: false, reason: "needs_reauth" }

  const spec = getConnectionProviderSpec(provider)
  const config = readOauthClientConfig(provider)
  if (!config) return { ok: false, reason: "config" }

  const result = await postTokenRequest(spec.oauth.tokenUrl, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  })
  if (!result.ok) {
    if (result.kind === "invalid_grant") {
      logger.warn("[connections] refresh grant dead", {
        teamId,
        provider,
        uid,
        detail: result.message,
      })
      // The grant is dead — surface it in Settings and to the model. Best-
      // effort write: the tool's narratable failure matters more than the flag.
      await markBindingNeedsReauth(teamId, provider, uid, { refreshToken })
      return { ok: false, reason: "needs_reauth" }
    }
    return { ok: false, reason: "transient" }
  }

  // The refresh response restates the grant — prefer it over the stored copy.
  const refreshedScopes =
    result.parsed.scopes.length > 0 ? result.parsed.scopes : storedScopes
  try {
    const revoked = await db.runTransaction(async (tx) => {
      const [connection, binding, currentSecret] = await tx.getAll(
        connRef,
        bindingRef,
        secretRef
      )
      // Uninstalled / disabled / disconnected mid-refresh: don't hand out
      // the token we just minted.
      if (!connection.exists) return "not_installed" as const
      if (isConnectionDisabled(connection.data())) return "disabled" as const
      if (!binding.exists || !currentSecret.exists)
        return "not_connected" as const
      // A concurrent refresh (or reconnect) already replaced the secret. Our
      // token is still valid for this call; just don't clobber theirs.
      if (
        currentSecret.data()?.refreshToken !== refreshToken ||
        currentSecret.data()?.accessToken !== secret.accessToken
      )
        return null
      if (binding.data()?.status !== "connected") {
        // A refresh that succeeds after a needs_reauth flag heals the binding.
        tx.update(bindingRef, {
          status: "connected",
          updatedAt: FieldValue.serverTimestamp(),
        })
      }
      tx.update(secretRef, {
        accessToken: result.parsed.accessToken,
        accessTokenExpiresAtMs: result.parsed.expiresAtMs,
        // Google occasionally rotates the refresh token on refresh.
        ...(result.parsed.refreshToken
          ? { refreshToken: result.parsed.refreshToken }
          : {}),
        ...(result.parsed.scopes.length > 0 ? { scopes: refreshedScopes } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      })
      return null
    })
    if (revoked) return { ok: false, reason: revoked }
  } catch (error) {
    // Persisting the refreshed token is an optimization — the token itself
    // is still valid for this call.
    logger.warn("[connections] refreshed token persist failed", error)
  }
  return {
    ok: true,
    accessToken: result.parsed.accessToken,
    grantedScopes: refreshedScopes,
  }
}

/** Live execution gate, distinct from resource discovery and cached dispatch. */
export async function assertConnectionAvailable(
  teamId: string,
  provider: ConnectionProvider,
  uid: string | undefined
): Promise<void> {
  const result = await resolveBindingAccessToken(teamId, provider, uid)
  if (result.ok) return
  throw new HttpsError(
    "failed-precondition",
    connectionUnavailableMessage(provider, result.reason)
  )
}

function connectionUnavailableMessage(
  provider: ConnectionProvider,
  reason: (BindingTokenResult & { ok: false })["reason"]
): string {
  const name = getConnectionProviderSpec(provider).name
  const action =
    reason === "not_installed"
      ? "Ask a team owner or admin to install it under Settings → Connections."
      : reason === "disabled"
        ? "Ask a team owner or admin to enable it under Settings → Connections."
        : reason === "config"
          ? "Ask an administrator to configure its server OAuth client."
          : reason === "transient"
            ? "Try again shortly."
            : "Connect or reconnect your account under Settings → Connections."
  return `${name} is unavailable (${reason}). ${action}`
}

export async function assertConnectionAgentAvailable(
  teamId: string,
  agentId: string,
  uid: string | undefined
): Promise<void> {
  const provider = getConnectionResourceProvider("agent", agentId)
  const resource = (
    await db.doc(integrationDocPath(teamId, agentId)).get()
  ).data()
  if (
    !provider ||
    !resource ||
    !isConnectionOwned(resource, provider) ||
    resource.archivedAt ||
    resource.enabled === false
  ) {
    throw new HttpsError(
      "failed-precondition",
      "This connection-provided agent is unavailable. Check its connection and resource settings under Settings → Connections."
    )
  }
  await assertConnectionAvailable(teamId, provider, uid)
}

/** Dependency failures recorded by resolveBindingAccessToken during a turn. */
const connectionFailures = new AsyncLocalStorage<{ message?: string }>()

/**
 * Keep structured tool errors for the model, but never accept a successful
 * turn that ran into a missing/disabled/disconnected connection. Ordinary
 * tool failures (a 404, a binary file) stay recoverable model input.
 */
export async function runWithConnectionToolErrors<T>(
  run: () => Promise<T>,
  onFailure?: (message: string) => Promise<void>
): Promise<T> {
  const failures: { message?: string } = {}
  const result = await connectionFailures.run(failures, run)
  if (failures.message) {
    await onFailure?.(failures.message)
    throw new HttpsError("failed-precondition", failures.message)
  }
  return result
}
