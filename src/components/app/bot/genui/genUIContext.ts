import type { GenUIValue } from "@lectornaut/shared/genui"
import type { InjectionKey, Ref } from "vue"

/** What `GenUISurface` hands down to every `GenUINode` in its tree. */
export interface GenUIContext {
  /** Field values keyed by input `name` — local until an action fires. */
  state: Record<string, GenUIValue | undefined>
  /** Superseded surface, read-only chat, or an action turn in flight. */
  disabled: Ref<boolean>
  fire: (action: { id: string; collect?: string[] }) => void
  /** Prefix for element ids (labels need unique `for` targets). */
  idPrefix: string
}

export const GenUIContextKey: InjectionKey<GenUIContext> = Symbol("genui")
