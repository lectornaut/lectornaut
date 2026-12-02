import type { CSSProperties } from "vue"
import type { ExternalToast } from "vue-sonner"
import { toast as sonner } from "vue-sonner"

/**
 * How long a toast stays up. Import `toast` from here, not from vue-sonner,
 * and most calls never pass a duration: the policy in `resolveDuration` picks
 * one from the toast's kind and content.
 *
 * - `short`      a reflexive confirmation of something the user just did and
 *                can see (Copied, Saved). Pass it explicitly.
 * - `default`    Sonner's 4s: a plain success or info line.
 * - `medium`     a plain error or warning, or any toast with a description:
 *                more to read, and a failure is worth a second glance.
 * - `long`       a toast with a button (action, cancel, Undo), or an error or
 *                warning with a description: time to read and decide.
 * - `persistent` a standing state or pending decision that stays true until
 *                someone acts (update ready to load, app offline). Pass it
 *                explicitly; the close button is always there.
 *
 * Hovering the stack pauses every timer, so these are floors, not deadlines.
 */
export const TOAST_DURATION = {
  short: 2_000,
  default: 4_000,
  medium: 6_000,
  long: 10_000,
  persistent: Infinity,
} as const

type TimedType = "success" | "info" | "warning" | "error" | "message"
type ToastMessage = Parameters<typeof sonner.success>[0]

const resolveDuration = (
  type: TimedType,
  data: ExternalToast
): number | undefined => {
  if (data.duration !== undefined) return data.duration
  if (data.action || data.cancel) return TOAST_DURATION.long
  const isAlert = type === "error" || type === "warning"
  if (isAlert)
    return data.description ? TOAST_DURATION.long : TOAST_DURATION.medium
  return data.description ? TOAST_DURATION.medium : undefined
}

/**
 * Applies the duration policy, and keeps the countdown bar (index.css) in
 * step with it: a finite non-default duration sets `--toast-duration`, a
 * persistent one adds `toast-persistent` to hide the bar.
 */
const withDuration = (
  type: TimedType,
  data: ExternalToast = {}
): ExternalToast => {
  const duration = resolveDuration(type, data)
  if (duration === undefined || duration === TOAST_DURATION.default) return data
  if (duration === Infinity) {
    return {
      ...data,
      duration,
      class: [data.class, "toast-persistent"].filter(Boolean).join(" "),
    }
  }
  return {
    ...data,
    duration,
    style: {
      ...data.style,
      "--toast-duration": `${duration}ms`,
    } as CSSProperties,
  }
}

const timed =
  (type: TimedType, show: typeof sonner.success) =>
  (message: ToastMessage, data?: ExternalToast) =>
    show(message, withDuration(type, data))

/**
 * vue-sonner's `toast` with the duration policy applied to every timed type.
 * `loading` and `promise` pass through: a loading toast never times out, and
 * a promise's outcome options are the caller's to set.
 */
export const toast: typeof sonner = Object.assign(
  timed("message", sonner),
  sonner,
  {
    success: timed("success", sonner.success),
    info: timed("info", sonner.info),
    warning: timed("warning", sonner.warning),
    error: timed("error", sonner.error),
    message: timed("message", sonner.message),
  }
)

/**
 * Toast message configuration for async operations.
 */
export interface ToastMessages {
  /** Message shown on successful completion */
  success: string
  /** Message shown on error (error.message added as description) */
  error: string
  /** Optional in-progress message shown before operation starts */
  info?: string
}

/**
 * Extended options for withToast with undo support.
 */
export interface WithToastOptions extends ToastMessages {
  /** Undo callback - if provided, shows "Undo" button in success toast */
  onUndo?: () => Promise<void>
  /** Label for undo button (default: "Undo") */
  undoLabel?: string
  /** Message shown after successful undo (default: "Restored") */
  undoSuccessMessage?: string
  /** Message shown if undo fails (default: "Failed to undo") */
  undoErrorMessage?: string
}

const getToastErrorDescription = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message
  }

  if (typeof error === "string") {
    return error
  }

  return "An unexpected error occurred"
}

const undoAction = (
  onUndo: () => Promise<void>,
  {
    label = "Undo",
    successMessage = "Restored",
    errorMessage = "Failed to undo",
  }: { label?: string; successMessage?: string; errorMessage?: string } = {}
): ExternalToast["action"] => ({
  label,
  onClick: async () => {
    try {
      await onUndo()
      toast.success(successMessage)
    } catch (error) {
      console.error("Undo failed:", error)
      toast.error(errorMessage)
    }
  },
})

/**
 * Wraps an async operation with consistent toast notifications.
 * Supports optional undo action button on success toast.
 *
 * @example
 * ```ts
 * // Basic usage
 * await withToast(
 *   () => api.createWorkspace(name),
 *   { success: "Created", error: "Failed" }
 * )
 *
 * // With undo support
 * await withToast(
 *   () => api.deleteItem(id),
 *   { success: "Deleted", error: "Failed", onUndo: () => api.restore(id) }
 * )
 * ```
 */
export async function withToast<T>(
  operation: () => Promise<T>,
  options: WithToastOptions | ToastMessages
): Promise<T> {
  const opts = options as WithToastOptions
  const loadingId = opts.info ? sonner.loading(opts.info) : undefined

  // Sonner fixes a toast's remaining time on mount, so a loading toast
  // updated in place keeps the default 4s. An outcome on the default timer
  // reuses it; a longer one (Undo, error) replaces it so its timer and
  // countdown bar start fresh, as the updater's outcomes do.
  const settle = (onDefaultTimer: boolean) => {
    if (loadingId === undefined || onDefaultTimer) return loadingId
    sonner.dismiss(loadingId)
    return undefined
  }

  let result: T
  try {
    result = await operation()
  } catch (error) {
    toast.error(opts.error, {
      id: settle(false),
      description: getToastErrorDescription(error),
    })
    throw error
  }

  if (opts.onUndo) {
    toast.success(opts.success, {
      id: settle(false),
      action: undoAction(opts.onUndo, {
        label: opts.undoLabel,
        successMessage: opts.undoSuccessMessage,
        errorMessage: opts.undoErrorMessage,
      }),
    })
  } else {
    toast.success(opts.success, { id: settle(true) })
  }

  return result
}

/**
 * Show a success toast with optional undo action.
 * Use when you need a toast without wrapping an async operation.
 */
export function showSuccessToast(
  message: string,
  options?: {
    onUndo?: () => Promise<void>
    undoLabel?: string
    duration?: number
  }
) {
  toast.success(message, {
    duration: options?.duration,
    action: options?.onUndo
      ? undoAction(options.onUndo, { label: options.undoLabel })
      : undefined,
  })
}

/**
 * Show an error toast.
 */
export function showErrorToast(message: string, description?: string) {
  toast.error(message, description ? { description } : undefined)
}
