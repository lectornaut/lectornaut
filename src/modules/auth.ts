import {
  cleanupSessionState,
  clearPersistedSessionId,
  registerSession,
  removeCurrentSession,
} from "@/composables/useDeviceSessions"
import { isTauri } from "@/composables/usePlatform"
import {
  BROWSER_FLOW_BLOCKED,
  BROWSER_FLOW_CANCELLED,
  showBrowserFlowToast,
  waitForPopupMessage,
} from "@/helpers/openExternalUrl"
import { toast, TOAST_DURATION } from "@/helpers/toast"
import { generateRandomString } from "@/helpers/utilities"
import { auth } from "@/modules/firebase"
import { i18n } from "@/modules/i18n"
import { emitter } from "@/modules/mitt"
import { resolveRedirect, router } from "@/modules/router"
import { setDefaultUserData } from "@/queries/setDefaultUserData"
import { syncCurrentUserAccountProfile } from "@/queries/userSettings"
import { invoke } from "@tauri-apps/api/core"
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link"
import type { FirebaseError } from "firebase/app"
import {
  createUserWithEmailAndPassword,
  getAdditionalUserInfo,
  getMultiFactorResolver,
  getRedirectResult,
  GoogleAuthProvider,
  isSignInWithEmailLink,
  OAuthProvider,
  SAMLAuthProvider,
  sendPasswordResetEmail,
  sendSignInLinkToEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithEmailLink,
  signInWithRedirect,
  type MultiFactorError,
  type UserCredential,
} from "firebase/auth"

// Type definitions for Tauri OAuth responses
interface OAuthResponse {
  id_token: string
  access_token?: string
}

/**
 * Run a system-browser OAuth command. The app can't see the browser tab, so
 * the waiting toast's Open reopens the auth URL (`reopen_oauth`) and Cancel
 * abandons the flow (`cancel_oauth`) for a closed tab. A timeout
 * is explained here and rethrown as a cancel, so callers only handle success,
 * `BROWSER_FLOW_CANCELLED`, or real errors.
 */
export async function invokeLoopbackOAuth<T>(
  command: "login_oauth" | "authorize_oauth",
  config: Record<string, unknown>
): Promise<T> {
  const run = invoke<T>(command, { config })
  showBrowserFlowToast(run, {
    onOpen: () => void invoke("reopen_oauth"),
    onCancel: () => void invoke("cancel_oauth"),
  })
  try {
    return await run
  } catch (error) {
    // Mirrors `TIMED_OUT` in oauth.rs.
    if (error !== "oauth_timeout") throw error
    const { t } = i18n.global
    toast.error(t("browserAuth.timedOut"), {
      description: t("browserAuth.timedOutDescription"),
    })
    throw BROWSER_FLOW_CANCELLED
  }
}

/**
 * Check if an error is a Firebase MFA challenge
 */
const isMfaError = (error: unknown): error is MultiFactorError => {
  return (
    error instanceof Error &&
    (error as FirebaseError).code === "auth/multi-factor-auth-required"
  )
}

/**
 * Unified error handler for authentication errors
 * Provides consistent error messaging across Tauri and Web
 * Intercepts MFA challenges and emits resolver dialog event
 */
const handleAuthError = (error: unknown, context: string): never => {
  console.error(`Error in ${context}:`, error)

  // Intercept MFA challenge — open the resolver dialog instead of showing an error
  if (isMfaError(error)) {
    const resolver = getMultiFactorResolver(auth, error)
    emitter.emit("Dialog.MfaResolver.Open", resolver)
    throw error
  }

  // Browser sign-in tab closed, cancelled or timed out (a timeout is already
  // explained) — not a failure to toast.
  if (error === BROWSER_FLOW_CANCELLED) throw error

  let message: string
  if (error instanceof Error) {
    const firebaseError = error as FirebaseError
    message = firebaseError.message || error.toString()
  } else if (typeof error === "string") {
    message = error
  } else {
    message = "An unexpected error occurred"
  }

  toast.error(message)
  throw error
}

export const emailForSignIn = useStorage("emailForSignIn", "")
export const lastAuthProvider = useStorage("lastAuthProvider", "")

/**
 * Sends a magic link email for authentication
 * Tauri: uses deep-link (lectornaut://verify) to receive the callback
 * Web: redirects to /enter where authenticateEmail() handles it
 */
export const sendAuthenticateEmail = async (email: string) => {
  let urlObj: URL
  if (isTauri.value) {
    urlObj = new URL("https://lectornaut.com/deeplink")
    urlObj.searchParams.append("target", "tauri")
  } else {
    urlObj = new URL(`${window.location.origin}/enter`)
    urlObj.searchParams.append("target", "web")
  }

  const redirect = resolveRedirect(router.currentRoute.value.query.redirect, "")
  if (redirect) {
    urlObj.searchParams.append("redirect", redirect)
  }

  const actionCodeSettings = {
    url: urlObj.toString(),
    handleCodeInApp: true,
  }

  return sendSignInLinkToEmail(auth, email, actionCodeSettings)
    .then(async () => {
      emailForSignIn.value = email
      lastAuthProvider.value = "email-link"
      toast.success("Authentication email sent", {
        duration: TOAST_DURATION.medium,
      })

      if (isTauri.value) {
        toast.loading("Waiting for email verification...", {
          id: "magic-link-wait",
          duration: Infinity,
        })
      }
    })
    .catch((error) => handleAuthError(error, "sendAuthenticateEmail"))
}

/**
 * Desktop: finish sign-in when an emailed link opens the app, whether it was
 * already running or the link started it. Uses the email saved when the link
 * was requested, so a restart in between doesn't lose it.
 */
export const listenForMagicLinks = async () => {
  // The link that started the app is reported both ways, and again on reload.
  let handled = ""

  const signIn = async (urls: string[] | null) => {
    const link = urls?.find((url) => url.startsWith("lectornaut://verify"))
    const email = emailForSignIn.value
    if (!link || link === handled || !email || auth.currentUser) return
    handled = link
    toast.dismiss("magic-link-wait")

    if (!isSignInWithEmailLink(auth, link)) {
      toast.error("Invalid sign-in link received")
      return
    }
    try {
      const result = await signInWithEmailLink(auth, email, link)
      emailForSignIn.value = null
      await finishAuthentication(result)
    } catch (error) {
      console.error("Magic link verification failed:", error)
      // The link is still good: let another click try again.
      if ((error as FirebaseError).code === "auth/network-request-failed") {
        handled = ""
      }
      toast.error("Magic link verification failed. Please try again.")
    }
  }

  // Until the saved session is restored, everyone looks signed out.
  await auth.authStateReady()
  await onOpenUrl(signIn)
  await signIn(await getCurrent())
}

/**
 * Sends a password reset email to the user
 * @param email - The email address to send the reset link to
 */
export const sendResetEmailPassword = async (email: string) => {
  return sendPasswordResetEmail(auth, email)
    .then(() => {
      toast.success("Password reset email sent", {
        duration: TOAST_DURATION.medium,
      })
    })
    .catch((error) => handleAuthError(error, "sendResetEmailPassword"))
}

export const finishAuthentication = async (result: UserCredential) => {
  toast.success("Logged in", { id: "auth-logged-in" })

  // Register device session (fire-and-forget)
  void registerSession(result.user.uid).catch((error) => {
    console.error("[auth] Failed to register session:", error)
  })

  if (getAdditionalUserInfo(result)?.isNewUser) {
    void setDefaultUserData().catch((error) => {
      console.error("[auth] Failed to initialize default user data:", error)
    })
    // A deep link (an invitation, a shared doc) beats onboarding: an invitee
    // joins that team instead of being asked to create their own.
    await router.push(
      resolveRedirect(router.currentRoute.value.query.redirect, "/welcome")
    )
  } else {
    void syncCurrentUserAccountProfile().catch((error) => {
      console.error("[auth] Failed to refresh user profile metadata:", error)
    })

    await router.push(resolveRedirect(router.currentRoute.value.query.redirect))
  }
}

/**
 * Completes the email link sign-in process
 * Checks if the current URL is a sign-in link and then signs the user in
 */
export const authenticateEmail = async () => {
  if (isSignInWithEmailLink(auth, window.location.href)) {
    let email = emailForSignIn.value
    if (!email) {
      email = window.prompt("Please provide your email for confirmation") || ""
    }

    if (email) {
      return signInWithEmailLink(auth, email, window.location.href)
        .then(async (result) => {
          emailForSignIn.value = null
          finishAuthentication(result)
        })
        .catch((error) => handleAuthError(error, "authenticateEmail"))
    }
  }
}

/**
 * Completes the OAuth sign-in process
 * Checks if the current URL has tokens and then signs the user in
 */
export const authenticateOAuth = async () => {
  const hash = window.location.hash.substring(1)
  const params = new URLSearchParams(hash)
  const idToken = params.get("id_token")
  const accessToken = params.get("access_token")
  const error = params.get("error")
  const state = params.get("state")

  if (error) {
    if (window.opener) {
      window.opener.postMessage(
        { type: "auth_error", error },
        window.location.origin
      )
      window.close()
    } else {
      toast.error(`Auth error: ${error}`)
    }
    return
  }

  if (idToken && window.opener) {
    window.opener.postMessage(
      {
        type: "auth_success",
        idToken,
        accessToken,
        state,
      },
      window.location.origin
    )
    window.close()
  }
}

type AuthPopupMessage =
  | { type: "auth_success"; idToken: string; accessToken: string | null }
  | { type: "auth_error"; error: string }

const isAuthPopupMessage = (data: unknown): data is AuthPopupMessage => {
  const type = (data as { type?: unknown } | null)?.type
  return type === "auth_success" || type === "auth_error"
}

const openAuthPopup = async (url: URL, providerName: string) => {
  const data = await waitForPopupMessage(
    url.toString(),
    isAuthPopupMessage
  ).catch((error) => {
    if (error !== BROWSER_FLOW_BLOCKED) throw error
    toast.error("Popup blocked. Please allow popups for this site.")
    throw new Error("Popup blocked")
  })
  if (data.type === "auth_error") throw new Error(data.error)

  const { idToken, accessToken } = data
  const credential =
    providerName === "google"
      ? GoogleAuthProvider.credential(idToken, accessToken)
      : new OAuthProvider(
          providerName === "microsoft" ? "microsoft.com" : "apple.com"
        ).credential({ idToken, accessToken: accessToken || undefined })
  try {
    const result = await signInWithCredential(auth, credential)
    lastAuthProvider.value = providerName
    finishAuthentication(result)
  } catch (error) {
    return handleAuthError(error, `signInWith${providerName}`)
  }
}

/**
 * Signs up a new user with email and password
 * @param email - User's email
 * @param password - User's password
 */
export const signUpWithEmailPassword = async (
  email: string,
  password: string
) => {
  return createUserWithEmailAndPassword(auth, email, password)
    .then(async (result) => {
      lastAuthProvider.value = "email-password"
      finishAuthentication(result)
    })
    .catch((error) => handleAuthError(error, "signUpWithEmailPassword"))
}

/**
 * Signs in a user with email and password
 * @param email - User's email
 * @param password - User's password
 */
export const signInWithEmailPassword = async (
  email: string,
  password: string
) => {
  return signInWithEmailAndPassword(auth, email, password)
    .then(async (result) => {
      lastAuthProvider.value = "email-password"
      finishAuthentication(result)
    })
    .catch((error) => handleAuthError(error, "signInWithEmailPassword"))
}

/**
 * Initiates the Google Sign-In flow
 * Handles both Tauri (via local server loopback) and Web (via popup) environments
 */
export const signInWithGoogle = async () => {
  if (isTauri.value) {
    try {
      const nonce = generateRandomString()
      const response = await invokeLoopbackOAuth<OAuthResponse>("login_oauth", {
        state: generateRandomString(),
        // PKCE verifier needs 43-128 chars; one UUID is 36.
        code_verifier: generateRandomString() + generateRandomString(),
        auth_url: import.meta.env.VITE_GOOGLE_AUTH_URL,
        token_url: import.meta.env.VITE_GOOGLE_TOKEN_URL,
        client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID,
        client_secret: import.meta.env.VITE_GOOGLE_CLIENT_SECRET,
        redirect_uri: import.meta.env.VITE_GOOGLE_REDIRECT_URI,
        scopes: "openid email profile",
        extra_params: {
          access_type: "offline",
          nonce,
        },
      })
      const credential = GoogleAuthProvider.credential(
        response.id_token,
        response.access_token
      )
      const result = await signInWithCredential(auth, credential)
      lastAuthProvider.value = "google"
      return finishAuthentication(result)
    } catch (error) {
      return handleAuthError(error, "signInWithGoogle (Tauri)")
    }
  } else {
    const state = generateRandomString()
    const redirectUri = `${window.location.origin}/enter`
    const url = new URL(import.meta.env.VITE_GOOGLE_AUTH_URL)
    url.searchParams.append("client_id", import.meta.env.VITE_GOOGLE_CLIENT_ID)
    url.searchParams.append("redirect_uri", redirectUri)
    url.searchParams.append("response_type", "id_token token")
    url.searchParams.append("scope", "openid email profile")
    url.searchParams.append("state", state)
    url.searchParams.append("nonce", generateRandomString())

    return openAuthPopup(url, "google")
  }
}

/**
 * Initiates the Microsoft Sign-In flow
 * Handles both Tauri (via local server loopback) and Web (via popup) environments
 */
export const signInWithMicrosoft = async () => {
  if (isTauri.value) {
    try {
      const nonce = generateRandomString()
      const response = await invokeLoopbackOAuth<OAuthResponse>("login_oauth", {
        state: generateRandomString(),
        // PKCE verifier needs 43-128 chars; one UUID is 36.
        code_verifier: generateRandomString() + generateRandomString(),
        auth_url: import.meta.env.VITE_MICROSOFT_AUTH_URL,
        token_url: import.meta.env.VITE_MICROSOFT_TOKEN_URL,
        client_id: import.meta.env.VITE_MICROSOFT_CLIENT_ID,
        client_secret: import.meta.env.VITE_MICROSOFT_CLIENT_SECRET,
        redirect_uri: import.meta.env.VITE_MICROSOFT_REDIRECT_URI,
        scopes: "openid email profile offline_access",
        extra_params: {
          nonce,
        },
      })
      const provider = new OAuthProvider("microsoft.com")
      const credential = provider.credential({
        idToken: response.id_token,
        accessToken: response.access_token,
      })
      const result = await signInWithCredential(auth, credential)
      lastAuthProvider.value = "microsoft"
      return finishAuthentication(result)
    } catch (error) {
      return handleAuthError(error, "signInWithMicrosoft (Tauri)")
    }
  } else {
    const state = generateRandomString()
    const url = new URL(import.meta.env.VITE_MICROSOFT_AUTH_URL)
    url.searchParams.append(
      "client_id",
      import.meta.env.VITE_MICROSOFT_CLIENT_ID
    )
    url.searchParams.append("redirect_uri", `${window.location.origin}/enter`)
    url.searchParams.append("response_type", "id_token token")
    url.searchParams.append("scope", "openid email profile offline_access")
    url.searchParams.append("response_mode", "fragment")
    url.searchParams.append("state", state)
    url.searchParams.append("nonce", generateRandomString())

    return openAuthPopup(url, "microsoft")
  }
}

/**
 * Initiates the Apple Sign-In flow
 * Handles both Tauri (via local server loopback) and Web (via popup) environments
 */
export const signInWithApple = async () => {
  if (isTauri.value) {
    try {
      const nonce = generateRandomString()
      const response = await invokeLoopbackOAuth<OAuthResponse>("login_oauth", {
        state: generateRandomString(),
        // PKCE verifier needs 43-128 chars; one UUID is 36.
        code_verifier: generateRandomString() + generateRandomString(),
        auth_url: import.meta.env.VITE_APPLE_AUTH_URL,
        token_url: import.meta.env.VITE_APPLE_TOKEN_URL,
        client_id: import.meta.env.VITE_APPLE_CLIENT_ID,
        client_secret: import.meta.env.VITE_APPLE_CLIENT_SECRET,
        redirect_uri: import.meta.env.VITE_APPLE_REDIRECT_URI,
        scopes: "name email",
        extra_params: {
          response_mode: "form_post",
          nonce,
        },
      })
      const provider = new OAuthProvider("apple.com")
      const credential = provider.credential({
        idToken: response.id_token,
        accessToken: response.access_token,
      })
      const result = await signInWithCredential(auth, credential)
      lastAuthProvider.value = "apple"
      return finishAuthentication(result)
    } catch (error) {
      return handleAuthError(error, "signInWithApple (Tauri)")
    }
  } else {
    const state = generateRandomString()
    const url = new URL(import.meta.env.VITE_APPLE_AUTH_URL)
    url.searchParams.append("client_id", import.meta.env.VITE_APPLE_CLIENT_ID)
    url.searchParams.append("redirect_uri", `${window.location.origin}/enter`)
    url.searchParams.append("response_type", "code id_token")
    url.searchParams.append("scope", "name email")
    url.searchParams.append("response_mode", "fragment")
    url.searchParams.append("state", state)
    url.searchParams.append("nonce", generateRandomString())

    return openAuthPopup(url, "apple")
  }
}

/**
 * Initiates an SSO redirect-based sign-in flow for SAML or OIDC providers.
 * @param providerId - Firebase provider ID (e.g., "saml.abc123" or "oidc.abc123")
 * @param loginHint - Optional email to pre-fill at the IdP (OIDC only)
 */
export const signInWithSsoRedirect = async (
  providerId: string,
  loginHint?: string
) => {
  const provider = providerId.startsWith("saml.")
    ? new SAMLAuthProvider(providerId)
    : new OAuthProvider(providerId)

  if (loginHint && provider instanceof OAuthProvider) {
    provider.setCustomParameters({ login_hint: loginHint })
  }

  await signInWithRedirect(auth, provider)
}

/**
 * Handles the redirect result after returning from an SSO IdP.
 * Should be called once on app mount (enter page).
 * Returns true if a redirect sign-in was completed.
 */
export const handleSsoRedirectResult = async (): Promise<boolean> => {
  try {
    const result = await getRedirectResult(auth)
    if (result) {
      lastAuthProvider.value = "sso"
      await finishAuthentication(result)
      return true
    }
  } catch (error) {
    if (isMfaError(error)) {
      const resolver = getMultiFactorResolver(auth, error)
      emitter.emit("Dialog.MfaResolver.Open", resolver)
    } else {
      console.error("SSO redirect result error:", error)
      toast.error(
        error instanceof Error
          ? error.message
          : "SSO sign-in failed. Please try again."
      )
    }
  }
  return false
}

/**
 * Logs out the current user and redirects to the home page
 */
export const logout = async () => {
  // Remove current session before signing out
  const currentUid = auth.currentUser?.uid
  if (currentUid) {
    await removeCurrentSession(currentUid).catch((error) => {
      console.error("[auth] Failed to remove session:", error)
    })
  }

  return auth
    .signOut()
    .then(async () => {
      toast.dismiss()
      toast.success("Logged out")
      await router.push("/enter")
    })
    .catch((error) => handleAuthError(error, "logout"))
}

/**
 * Force-logout when the current session was revoked from another device.
 * Skips session doc removal (already deleted) and toast (dialog handles UX).
 */
let loggingOutRevoked = false

export const logoutRevoked = async () => {
  if (loggingOutRevoked) return
  loggingOutRevoked = true

  cleanupSessionState()
  clearPersistedSessionId()

  try {
    await auth.signOut()
    await router.push("/enter")
  } catch (error) {
    handleAuthError(error as FirebaseError, "logoutRevoked")
  } finally {
    loggingOutRevoked = false
  }
}
