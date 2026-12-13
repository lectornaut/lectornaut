import { z } from "zod"
import { timestampSchema } from "./_primitives"

/**
 * Team security + SSO schemas — mirror `src/types/sso.ts`.
 *
 * `ITeamSecurityConfig` is read via the `useSsoConfig` composable and written
 * only by Cloud Functions. Per-protocol sub-configs (`saml`, `oidc`)
 * are optional on the parent to let teams store either without the other.
 */

export const ssoProtocolSchema = z.enum(["saml", "oidc"])

export const samlConfigSchema = z.object({
  idpEntityId: z.string(),
  ssoUrl: z.string(),
  certificate: z.string(),
})

export const oidcConfigSchema = z.object({
  issuer: z.string(),
  clientId: z.string(),
})

export const ssoConfigSchema = z.object({
  enabled: z.boolean(),
  protocol: ssoProtocolSchema,
  providerId: z.string(),
  domains: z.array(z.string()),
  /** Domains proven via DNS TXT — only these enforce SSO or route logins. */
  verifiedDomains: z.array(z.string()).optional(),
  /** Per-domain TXT token: `lectornaut-domain-verification=<token>`. */
  verificationTokens: z.record(z.string(), z.string()).optional(),
  enforced: z.boolean(),
  autoProvision: z.boolean(),
  defaultRole: z.enum(["member", "guest"]),
  saml: samlConfigSchema.optional(),
  oidc: oidcConfigSchema.optional(),
})

export const loginMethodsSchema = z.object({
  emailPassword: z.boolean(),
  magicLink: z.boolean(),
  google: z.boolean(),
  microsoft: z.boolean(),
  apple: z.boolean(),
  sso: z.boolean(),
})

/**
 * `teams/{teamId}/settings/security` — written only by functions (sso.ts), and
 * each callable merges just its own slice (`updateTeamLoginMethods` writes
 * `loginMethods`, `updateTeamApprovedDomains` writes `approvedDomains`,
 * `configureSso` writes `sso` + `configuredBy`). So every slice is optional;
 * readers fall back to `defaultLoginMethods` / `defaultSsoConfig` / `[]`.
 */
export const teamSecurityConfigSchema = z.object({
  loginMethods: loginMethodsSchema.optional(),
  approvedDomains: z.array(z.string()).optional(),
  sso: ssoConfigSchema.optional(),
  configuredBy: z.string().optional(),
  updatedAt: timestampSchema,
})

export const ssoResolveResultSchema = z.object({
  sso: z.boolean(),
  providerId: z.string().optional(),
  enforced: z.boolean().optional(),
})
