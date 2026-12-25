import { getApp } from "firebase-admin/app"
import { FieldValue } from "firebase-admin/firestore"
import * as logger from "firebase-functions/logger"
import {
  CallableRequest,
  HttpsError,
  onCall,
} from "firebase-functions/v2/https"
import { createHash } from "node:crypto"
import { resolveTxt } from "node:dns/promises"
import { logEvent } from "./audit.js"
import { assertAuthenticated } from "./auth.js"
import { effectivePlanKey } from "./domain.js"
import { auth, db } from "./firebase.js"
import { can } from "./permissions.js"
import { CALLABLE_OPTS } from "./runtimeConfig.js"
import { safeFetch } from "./safeFetch.js"
import { Actor, Capabilities, type IMembershipRole } from "./types.js"

// ============================================================================
// Helpers
// ============================================================================

function assertString(value: unknown, field: string): string {
  if (!value || typeof value !== "string") {
    throw new HttpsError(
      "invalid-argument",
      `${field} must be a non-empty string.`
    )
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new HttpsError(
      "invalid-argument",
      `${field} must be a non-empty string.`
    )
  }
  return trimmed
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HttpsError(
      "invalid-argument",
      `${field} must be a non-empty array.`
    )
  }
  return value.map((v, i) => assertString(v, `${field}[${i}]`).toLowerCase())
}

function buildContext(request: CallableRequest) {
  const raw = request.rawRequest
  const ip =
    (raw?.headers?.["x-forwarded-for"] as string | undefined) ??
    raw?.ip ??
    undefined
  const userAgent = raw?.headers?.["user-agent"] as string | undefined
  const context: Record<string, string> = {}
  if (ip) context.ip = ip
  if (userAgent) context.userAgent = userAgent
  return Object.keys(context).length > 0 ? context : undefined
}

async function requireTeamAdmin(
  teamId: string,
  userId: string
): Promise<{ role: IMembershipRole; actor: Actor }> {
  const membershipSnap = await db
    .doc(`teams/${teamId}/memberships/${userId}`)
    .get()

  if (!membershipSnap.exists) {
    throw new HttpsError("permission-denied", "User is not a team member.")
  }

  const role = membershipSnap.data()?.role as IMembershipRole
  if (
    !can(userId, Capabilities.MANAGE_SECURITY, {
      scope: "team",
      teamRole: role,
    })
  ) {
    throw new HttpsError(
      "permission-denied",
      "You do not have permission to manage security settings."
    )
  }

  const actor: Actor = {
    userId,
    email: membershipSnap.data()?.user?.email,
    role,
  }

  return { role, actor }
}

async function requireEnterprisePlan(teamId: string) {
  const teamSnap = await db.doc(`teams/${teamId}`).get()
  if (!teamSnap.exists) {
    throw new HttpsError("not-found", "Team not found.")
  }
  if (effectivePlanKey(teamSnap.data()?.billing) !== "enterprise") {
    throw new HttpsError(
      "failed-precondition",
      "SSO is only available on the Enterprise plan."
    )
  }
}

/**
 * Domain ownership proof. A domain only enters the global `sso-domains`
 * index — the thing that blocks non-SSO sign-in and routes logins to a
 * team's IdP for every user at that domain — after the team publishes
 * `lectornaut-domain-verification=<token>` as a DNS TXT record on it.
 * The token is derived from (teamId, domain) so it's stable across
 * re-saves and one team can't overwrite another's pending claim; it isn't
 * secret, the proof is control of the domain's DNS.
 */
export const DOMAIN_VERIFICATION_PREFIX = "lectornaut-domain-verification="

export function domainVerificationToken(teamId: string, domain: string) {
  return createHash("sha256")
    .update(`${teamId}:${domain}`)
    .digest("hex")
    .slice(0, 32)
}

/**
 * Create-or-update an Identity Platform provider. Only "not found" falls
 * through to create; anything else (bad cert, bad issuer, bad ID) surfaces
 * as invalid-argument with Auth's message instead of an opaque INTERNAL.
 */
async function upsertProviderConfig(
  providerId: string,
  config: Parameters<typeof auth.createProviderConfig>[0]
) {
  try {
    const exists = await auth.getProviderConfig(providerId).then(
      () => true,
      (e: { code?: string }) => {
        if (e?.code === "auth/configuration-not-found") return false
        throw e
      }
    )
    if (exists) await auth.updateProviderConfig(providerId, config)
    else await auth.createProviderConfig(config)
  } catch (e) {
    logger.error("SSO provider upsert failed", { providerId, error: e })
    throw new HttpsError(
      "invalid-argument",
      `Identity provider rejected the configuration: ${(e as Error).message}`
    )
  }
}

function isValidDomain(domain: string): boolean {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
    domain
  )
}

function isValidUrl(url: string): boolean {
  try {
    new URL(url)
    return true
  } catch {
    return false
  }
}

function isValidPemCertificate(cert: string): boolean {
  const trimmed = cert.trim()
  return (
    trimmed.startsWith("-----BEGIN CERTIFICATE-----") &&
    trimmed.includes("-----END CERTIFICATE-----")
  )
}

// ============================================================================
// configureSso
// ============================================================================

export const configureSso = onCall({ ...CALLABLE_OPTS }, async (request) => {
  assertAuthenticated(request)

  const teamId = assertString(request.data?.teamId, "teamId")
  const protocol = assertString(request.data?.protocol, "protocol")
  const domains = assertStringArray(request.data?.domains, "domains")
  const enforced = Boolean(request.data?.enforced)
  const autoProvision = Boolean(request.data?.autoProvision)
  const defaultRole = request.data?.defaultRole === "guest" ? "guest" : "member"

  if (protocol !== "saml" && protocol !== "oidc") {
    throw new HttpsError(
      "invalid-argument",
      'Protocol must be "saml" or "oidc".'
    )
  }

  if (domains.length > 50) {
    throw new HttpsError(
      "invalid-argument",
      "A maximum of 50 domains can be configured per team."
    )
  }

  // Validate domains
  for (const domain of domains) {
    if (!isValidDomain(domain)) {
      throw new HttpsError("invalid-argument", `Invalid domain: ${domain}`)
    }
  }

  // Auth + permission check
  const { actor } = await requireTeamAdmin(teamId, request.auth.uid)
  await requireEnterprisePlan(teamId)

  // Identity Platform requires the part after "saml."/"oidc." to start with a
  // lowercase letter; Firestore auto-IDs are mixed-case. Teams whose ID
  // already qualifies keep the original `<protocol>.<teamId>` so existing
  // provider configs stay addressable.
  const providerSlug = /^[a-z]/.test(teamId) ? teamId : `team-${teamId}`
  const providerId = `${protocol}.${providerSlug}`

  // Register or update the Firebase Auth provider (idempotent, outside transaction)
  let ssoDoc: Record<string, unknown>

  if (protocol === "saml") {
    const idpEntityId = assertString(
      request.data?.saml?.idpEntityId,
      "saml.idpEntityId"
    )
    const ssoUrl = assertString(request.data?.saml?.ssoUrl, "saml.ssoUrl")
    const certificate = assertString(
      request.data?.saml?.certificate,
      "saml.certificate"
    )

    if (!isValidUrl(ssoUrl)) {
      throw new HttpsError("invalid-argument", "Invalid SAML SSO URL.")
    }
    if (!isValidPemCertificate(certificate)) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid SAML certificate. Must be PEM format."
      )
    }

    const projectId = getApp().options.projectId
    const samlConfig = {
      providerId,
      displayName: `SSO for team ${teamId}`,
      enabled: true,
      idpEntityId,
      ssoURL: ssoUrl,
      x509Certificates: [certificate],
      rpEntityId: `firebase-${projectId}`,
      callbackURL: `https://${projectId}.firebaseapp.com/__/auth/handler`,
    }

    await upsertProviderConfig(providerId, samlConfig)

    ssoDoc = {
      sso: {
        enabled: true,
        protocol: "saml",
        providerId,
        domains,
        enforced,
        autoProvision,
        defaultRole,
        saml: { idpEntityId, ssoUrl, certificate },
      },
      configuredBy: request.auth.uid,
      updatedAt: FieldValue.serverTimestamp(),
    }
  } else {
    // OIDC
    const issuer = assertString(request.data?.oidc?.issuer, "oidc.issuer")
    const clientId = assertString(request.data?.oidc?.clientId, "oidc.clientId")
    const clientSecret = assertString(
      request.data?.oidc?.clientSecret,
      "oidc.clientSecret"
    )

    if (!isValidUrl(issuer)) {
      throw new HttpsError("invalid-argument", "Invalid OIDC issuer URL.")
    }

    const oidcConfig = {
      providerId,
      displayName: `SSO for team ${teamId}`,
      enabled: true,
      issuer,
      clientId,
      clientSecret,
      responseType: { idToken: true },
    }

    await upsertProviderConfig(providerId, oidcConfig)

    ssoDoc = {
      sso: {
        enabled: true,
        protocol: "oidc",
        providerId,
        domains,
        enforced,
        autoProvision,
        defaultRole,
        oidc: { issuer, clientId },
      },
      configuredBy: request.auth.uid,
      updatedAt: FieldValue.serverTimestamp(),
    }
  }

  const verificationTokens = Object.fromEntries(
    domains.map((d) => [d, domainVerificationToken(teamId, d)])
  )

  // Atomic transaction: domain conflict check + security doc + domain index writes.
  // Only domains this team has already proven (verifiedDomains) are written
  // to the global index; new domains stay pending until verifySsoDomain.
  await db.runTransaction(async (transaction) => {
    const existingSecuritySnap = await transaction.get(
      db.doc(`teams/${teamId}/settings/security`)
    )
    const previous = existingSecuritySnap.data()?.sso
    // Everything is allowed until an admin says otherwise; saving the SSO form
    // must not undo what they turned off. First-time setup turns SSO itself on.
    const loginMethods = {
      emailPassword: true,
      magicLink: true,
      google: true,
      microsoft: true,
      apple: true,
      sso: true,
      ...existingSecuritySnap.data()?.loginMethods,
      ...(previous?.enabled ? {} : { sso: true }),
    }
    const previousDomains: string[] = previous?.domains ?? []
    const previousVerified: string[] = previous?.verifiedDomains ?? []
    const keptVerified = domains.filter((d) => previousVerified.includes(d))
    const removedDomains = previousDomains.filter((d) => !domains.includes(d))

    // All reads before any write: current + removed index docs.
    const domainSnaps = domains.length
      ? await transaction.getAll(
          ...domains.map((d) => db.doc(`sso-domains/${d}`))
        )
      : []
    const removedSnaps = removedDomains.length
      ? await transaction.getAll(
          ...removedDomains.map((d) => db.doc(`sso-domains/${d}`))
        )
      : []

    // A domain another team has *verified* can't be claimed. Unverified
    // (legacy) index entries don't block: DNS proof decides ownership.
    for (let i = 0; i < domainSnaps.length; i++) {
      const data = domainSnaps[i].data()
      if (data && data.teamId !== teamId && data.verified === true) {
        throw new HttpsError(
          "already-exists",
          `Domain "${domains[i]}" is already claimed by another team.`
        )
      }
    }

    transaction.set(
      db.doc(`teams/${teamId}/settings/security`),
      {
        ...ssoDoc,
        loginMethods,
        sso: {
          ...(ssoDoc.sso as Record<string, unknown>),
          verifiedDomains: keptVerified,
          verificationTokens,
        },
      },
      { merge: true }
    )

    for (const domain of keptVerified) {
      transaction.set(db.doc(`sso-domains/${domain}`), {
        teamId,
        providerId,
        enforced,
        verified: true,
      })
    }

    // Remove this team's index docs for domains it dropped — never another team's.
    removedSnaps.forEach((snap) => {
      if (snap.data()?.teamId === teamId) transaction.delete(snap.ref)
    })
  })

  // Audit log
  await logEvent({
    teamId,
    actor,
    action: "sso.configured",
    resource: { type: "security", id: teamId },
    context: buildContext(request),
    changes: {
      after: { protocol, domains, enforced, autoProvision, defaultRole },
      fields: [
        "protocol",
        "domains",
        "enforced",
        "autoProvision",
        "defaultRole",
      ],
    },
  })

  return { success: true, providerId }
})

// ============================================================================
// verifySsoDomain
// ============================================================================

export const verifySsoDomain = onCall({ ...CALLABLE_OPTS }, async (request) => {
  assertAuthenticated(request)

  const teamId = assertString(request.data?.teamId, "teamId")
  const domain = assertString(request.data?.domain, "domain").toLowerCase()

  const { actor } = await requireTeamAdmin(teamId, request.auth.uid)
  await requireEnterprisePlan(teamId)

  const securityRef = db.doc(`teams/${teamId}/settings/security`)
  const sso = (await securityRef.get()).data()?.sso
  if (
    !sso?.enabled ||
    !sso.providerId ||
    !(sso.domains ?? []).includes(domain)
  ) {
    throw new HttpsError(
      "not-found",
      `Domain "${domain}" is not part of this team's SSO configuration.`
    )
  }

  const expected =
    DOMAIN_VERIFICATION_PREFIX + domainVerificationToken(teamId, domain)
  let records: string[][] = []
  try {
    records = await resolveTxt(domain)
  } catch {
    // NXDOMAIN / no TXT records — falls through to the not-found error.
  }
  if (!records.some((chunks) => chunks.join("").trim() === expected)) {
    throw new HttpsError(
      "failed-precondition",
      `TXT record not found on ${domain}. DNS changes can take a while to propagate.`
    )
  }

  await db.runTransaction(async (transaction) => {
    const indexRef = db.doc(`sso-domains/${domain}`)
    const [indexSnap, securitySnap] = await transaction.getAll(
      indexRef,
      securityRef
    )
    const existing = indexSnap.data()
    if (existing && existing.teamId !== teamId && existing.verified === true) {
      throw new HttpsError(
        "already-exists",
        `Domain "${domain}" is already claimed by another team.`
      )
    }
    const current = securitySnap.data()?.sso
    if (!current?.providerId || !(current.domains ?? []).includes(domain)) {
      throw new HttpsError("aborted", "SSO configuration changed. Try again.")
    }
    transaction.set(indexRef, {
      teamId,
      providerId: current.providerId,
      enforced: Boolean(current.enforced),
      verified: true,
    })
    transaction.update(securityRef, {
      "sso.verifiedDomains": FieldValue.arrayUnion(domain),
      updatedAt: FieldValue.serverTimestamp(),
    })
  })

  await logEvent({
    teamId,
    actor,
    action: "sso.domain_verified",
    resource: { type: "security", id: teamId },
    context: buildContext(request),
    changes: { after: { domain }, fields: ["verifiedDomains"] },
  })

  return { verified: true }
})

// ============================================================================
// deleteSso
// ============================================================================

export const deleteSso = onCall({ ...CALLABLE_OPTS }, async (request) => {
  assertAuthenticated(request)

  const teamId = assertString(request.data?.teamId, "teamId")
  const { actor } = await requireTeamAdmin(teamId, request.auth.uid)

  const securitySnap = await db.doc(`teams/${teamId}/settings/security`).get()
  if (!securitySnap.exists) {
    throw new HttpsError("not-found", "No SSO configuration found.")
  }

  const ssoConfig = securitySnap.data()?.sso
  if (!ssoConfig?.providerId) {
    throw new HttpsError("not-found", "No SSO provider configured.")
  }

  // Delete Firebase Auth provider
  try {
    await auth.deleteProviderConfig(ssoConfig.providerId)
  } catch (error) {
    logger.warn(
      `Failed to delete provider config ${ssoConfig.providerId}:`,
      error
    )
  }

  // Delete this team's domain index docs and clear SSO config. Listed
  // domains may be unverified and indexed by another team — leave those.
  const batch = db.batch()
  const domains: string[] = ssoConfig.domains ?? []
  const domainSnaps = domains.length
    ? await db.getAll(...domains.map((d) => db.doc(`sso-domains/${d}`)))
    : []
  for (const snap of domainSnaps) {
    if (snap.data()?.teamId === teamId) batch.delete(snap.ref)
  }

  batch.update(db.doc(`teams/${teamId}/settings/security`), {
    "sso.enabled": false,
    "sso.providerId": "",
    "sso.domains": [],
    "sso.verifiedDomains": [],
    "sso.verificationTokens": FieldValue.delete(),
    "sso.enforced": false,
    "sso.autoProvision": false,
    "sso.saml": FieldValue.delete(),
    "sso.oidc": FieldValue.delete(),
    "loginMethods.sso": false,
    updatedAt: FieldValue.serverTimestamp(),
  })

  await batch.commit()

  await logEvent({
    teamId,
    actor,
    action: "sso.deleted",
    resource: { type: "security", id: teamId },
    context: buildContext(request),
  })

  return { success: true }
})

/**
 * Free a team's SSO claims before the team itself is deleted. The domain index
 * is top-level, so it would outlive the team: its domains could never be
 * claimed again and its people would still be sent to a dead provider. Domains
 * are allowed to throw (once the team is gone nobody can retry); the provider
 * is best-effort.
 */
export async function releaseTeamSso(teamId: string): Promise<void> {
  const [domains, security] = await Promise.all([
    db.collection("sso-domains").where("teamId", "==", teamId).get(),
    db.doc(`teams/${teamId}/settings/security`).get(),
  ])
  await Promise.all(domains.docs.map((domain) => domain.ref.delete()))
  const providerId = security.data()?.sso?.providerId
  if (!providerId) return
  try {
    await auth.deleteProviderConfig(providerId)
  } catch (error) {
    logger.warn(`Failed to delete provider config ${providerId}:`, error)
  }
}

// ============================================================================
// testSsoConnection
// ============================================================================

export const testSsoConnection = onCall(
  { ...CALLABLE_OPTS },
  async (request) => {
    assertAuthenticated(request)

    const teamId = assertString(request.data?.teamId, "teamId")
    await requireTeamAdmin(teamId, request.auth.uid)

    const protocol = assertString(request.data?.protocol, "protocol")

    if (protocol === "saml") {
      const certificate = assertString(
        request.data?.saml?.certificate,
        "saml.certificate"
      )
      const ssoUrl = assertString(request.data?.saml?.ssoUrl, "saml.ssoUrl")

      if (!isValidPemCertificate(certificate)) {
        return {
          valid: false,
          error:
            "Invalid certificate format. Must be a PEM-encoded X.509 certificate.",
        }
      }
      if (!isValidUrl(ssoUrl)) {
        return { valid: false, error: "Invalid SSO URL." }
      }

      return { valid: true }
    }

    if (protocol === "oidc") {
      const issuer = assertString(request.data?.oidc?.issuer, "oidc.issuer")

      if (!isValidUrl(issuer)) {
        return { valid: false, error: "Invalid issuer URL." }
      }

      // Try to fetch the OIDC discovery document (with timeout)
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 10_000)
      try {
        const wellKnownUrl =
          issuer.replace(/\/$/, "") + "/.well-known/openid-configuration"
        const response = await safeFetch(wellKnownUrl, {
          signal: controller.signal,
          maxBytes: 256 * 1024,
        })
        if (!response.ok) {
          return {
            valid: false,
            error: `OIDC discovery failed: HTTP ${response.status}`,
          }
        }
        const data = JSON.parse(response.body.toString("utf8")) as Record<
          string,
          unknown
        >
        if (!data.issuer || !data.authorization_endpoint || !data.jwks_uri) {
          return {
            valid: false,
            error:
              "OIDC discovery document is missing required fields (issuer, authorization_endpoint, jwks_uri).",
          }
        }
        return { valid: true }
      } catch (error) {
        const message =
          error instanceof Error && error.name === "AbortError"
            ? "OIDC issuer did not respond within 10 seconds."
            : `Could not reach OIDC issuer: ${
                error instanceof Error ? error.message : "unknown error"
              }`
        return { valid: false, error: message }
      } finally {
        clearTimeout(timeoutId)
      }
    }

    return { valid: false, error: "Invalid protocol." }
  }
)

// ============================================================================
// resolveSsoProvider
// ============================================================================

/**
 * Resolve an email domain to its SSO provider (unauthenticated).
 *
 * Security note: This function is intentionally unauthenticated because it
 * runs before the user has signed in. An attacker could enumerate which email
 * domains have SSO configured, but this only reveals that a domain uses SSO —
 * not whether specific users exist. The maxInstances cap (20) provides
 * natural rate limiting. If domain enumeration becomes a concern, consider
 * adding a rate-limit check by IP (e.g., via a Firestore counter or Cloud
 * Armor policy).
 */
export const resolveSsoProvider = onCall(
  {
    ...CALLABLE_OPTS,
    maxInstances: 20,
  },
  async (request) => {
    const email = request.data?.email
    if (!email || typeof email !== "string") {
      return { sso: false }
    }

    const parts = email.trim().toLowerCase().split("@")
    if (parts.length !== 2) {
      return { sso: false }
    }

    const domain = parts[1]
    const domainSnap = await db.doc(`sso-domains/${domain}`).get()

    if (!domainSnap.exists) {
      return { sso: false }
    }

    const data = domainSnap.data()
    if (!data?.providerId || !data?.teamId || data.verified !== true) {
      return { sso: false }
    }

    // Two reads are intentional: the domain doc is a fast-lookup index, but we
    // verify against the canonical security config to ensure SSO hasn't been
    // disabled since the domain doc was written.
    const securitySnap = await db
      .doc(`teams/${data.teamId}/settings/security`)
      .get()
    const ssoConfig = securitySnap.data()?.sso
    if (!ssoConfig?.enabled) {
      return { sso: false }
    }

    return {
      sso: true,
      providerId: data.providerId,
      enforced: Boolean(data.enforced),
    }
  }
)

// ============================================================================
// updateTeamLoginMethods
// ============================================================================

export const updateTeamLoginMethods = onCall(
  { ...CALLABLE_OPTS },
  async (request) => {
    assertAuthenticated(request)

    const teamId = assertString(request.data?.teamId, "teamId")
    const { actor } = await requireTeamAdmin(teamId, request.auth.uid)
    await requireEnterprisePlan(teamId)

    const methods = request.data?.loginMethods
    if (!methods || typeof methods !== "object") {
      throw new HttpsError(
        "invalid-argument",
        "loginMethods must be an object."
      )
    }

    const loginMethods: Record<string, boolean> = {
      emailPassword: Boolean(methods.emailPassword),
      magicLink: Boolean(methods.magicLink),
      google: Boolean(methods.google),
      microsoft: Boolean(methods.microsoft),
      apple: Boolean(methods.apple),
      sso: Boolean(methods.sso),
    }

    // At least one non-SSO login method must remain enabled.
    // SSO alone is insufficient because it only covers users whose email domain
    // is configured — all other users (new invitees, personal emails, admins
    // outside the SSO domain) would be permanently locked out.
    const nonSsoMethods = [
      loginMethods.emailPassword,
      loginMethods.magicLink,
      loginMethods.google,
      loginMethods.microsoft,
      loginMethods.apple,
    ]
    if (!nonSsoMethods.some(Boolean)) {
      throw new HttpsError(
        "invalid-argument",
        "At least one non-SSO login method must remain enabled to prevent orphaned access."
      )
    }

    await db.doc(`teams/${teamId}/settings/security`).set(
      {
        loginMethods,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )

    await logEvent({
      teamId,
      actor,
      action: "security.login_methods.updated",
      resource: { type: "security", id: teamId },
      context: buildContext(request),
      changes: { after: loginMethods, fields: Object.keys(loginMethods) },
    })

    return { success: true }
  }
)

// ============================================================================
// updateTeamApprovedDomains
// ============================================================================

export const updateTeamApprovedDomains = onCall(
  { ...CALLABLE_OPTS },
  async (request) => {
    assertAuthenticated(request)

    const teamId = assertString(request.data?.teamId, "teamId")
    const { actor } = await requireTeamAdmin(teamId, request.auth.uid)
    await requireEnterprisePlan(teamId)

    const rawDomains = request.data?.approvedDomains
    if (!Array.isArray(rawDomains)) {
      throw new HttpsError(
        "invalid-argument",
        "approvedDomains must be an array."
      )
    }

    // Normalize and validate domains (empty array is valid — removes all)
    const approvedDomains: string[] = rawDomains
      .map((d: unknown) =>
        typeof d === "string" ? d.trim().toLowerCase() : ""
      )
      .filter(Boolean)

    for (const domain of approvedDomains) {
      if (!isValidDomain(domain)) {
        throw new HttpsError("invalid-argument", `Invalid domain: ${domain}`)
      }
    }

    await db.doc(`teams/${teamId}/settings/security`).set(
      {
        approvedDomains,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )

    await logEvent({
      teamId,
      actor,
      action: "security.approved_domains.updated",
      resource: { type: "security", id: teamId },
      context: buildContext(request),
      changes: { after: { approvedDomains }, fields: ["approvedDomains"] },
    })

    return { success: true }
  }
)
