import type { GenUIValue } from "@lectornaut/shared/genui"
import type { InjectionKey, Ref } from "vue"

/** What `GenUISurface` hands down to every `GenUINode` in its tree. */
export interface GenUIContext {
  /** Field values keyed by input `name` — local until an action fires. */
  state: Record<string, GenUIValue | undefined>
  /** Superseded surface, read-only chat, or an action turn in flight. */
  disabled: Ref<boolean>
  /** Id of the action whose turn is in flight — its button shows a spinner. */
  firingId: Ref<string | null>
  fire: (action: { id: string; collect?: string[] }) => void
  /** Required fields left empty by the last blocked action. */
  invalid: Record<string, boolean>
  /** Enter in an input: press the first button that collects `name`. */
  submitFrom: (name: string) => void
  /** Prefix for element ids (labels need unique `for` targets). */
  idPrefix: string
}

export const GenUIContextKey: InjectionKey<GenUIContext> = Symbol("genui")
