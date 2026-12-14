<script setup lang="ts">
/**
 * A `renderUI` tool call rendered as a live surface (shared/genui.ts).
 *
 * - The spec is the persisted tool INPUT, so reload / history / pop-outs
 *   re-render with no extra storage. It's re-validated here — the client
 *   never trusts a stored tree.
 * - Same `surfaceId` rendered again later in the branch = an update: only the
 *   latest instance is live; earlier ones collapse to a one-line stub.
 * - Field values live in local state; only a declared action round-trips,
 *   as a user turn carrying `uiAction` (`sendUIAction`).
 */
import {
  BotChatContextKey,
  type BotChatToolCall,
} from "@/composables/useBotChat"
import {
  GENUI_TOOL_NAME,
  genUIFieldNames,
  genUIMissingRequired,
  parseGenUISpec,
  walkGenUI,
  type GenUIAction,
  type GenUIValue,
} from "@lectornaut/shared/genui"
import {
  computed,
  inject,
  provide,
  reactive,
  ref,
  toRaw,
  useId,
  watch,
} from "vue"
import GenUINode from "./GenUINode.vue"
import { GenUIContextKey } from "./genUIContext"

const props = defineProps<{ tool: BotChatToolCall }>()
const emit = defineEmits<{ action: [action: GenUIAction] }>()

const botChat = inject(BotChatContextKey, null)
const { t } = useI18n()

type RenderUIInput = { surfaceId?: unknown; title?: unknown; spec?: unknown }
const input = computed(() => (props.tool.input ?? {}) as RenderUIInput)
const spec = computed(() => {
  const parsed = parseGenUISpec({
    surfaceId: input.value.surfaceId,
    title: input.value.title,
    spec: input.value.spec,
  })
  return parsed.ok ? parsed.spec : null
})

// The latest accepted render of this surfaceId in the current branch.
// Compared by raw identity: segments are mutated in place, never cloned.
const isLatest = computed(() => {
  const id = spec.value?.surfaceId
  if (!id || !botChat) return true
  let latest: BotChatToolCall | null = null
  for (const message of botChat.messages.value) {
    for (const segment of message.segments ?? []) {
      if (segment.kind !== "tool") continue
      const tool = segment.tool
      if (
        tool.name === GENUI_TOOL_NAME &&
        (tool.input as RenderUIInput | undefined)?.surfaceId === id &&
        (tool.output as { ok?: boolean } | undefined)?.ok !== false
      )
        latest = tool
    }
  }
  return !latest || toRaw(latest) === toRaw(props.tool)
})

const state = reactive<Record<string, GenUIValue | undefined>>({})
const invalid = reactive<Record<string, boolean>>({})
// Re-seed only when the tree itself changes (a reconcile hands back an equal
// spec string, so in-progress input survives it).
watch(
  () => input.value.spec,
  () => {
    for (const key of Object.keys(state)) delete state[key]
    for (const key of Object.keys(invalid)) delete invalid[key]
    Object.assign(state, structuredClone(toRaw(spec.value?.state ?? {})))
  },
  { immediate: true }
)

const firingId = ref<string | null>(null)
const firing = computed(() => firingId.value !== null)
const disabled = computed(
  () =>
    !isLatest.value ||
    firing.value ||
    (botChat ? botChat.isSending.value || !botChat.canEditActive.value : false)
)

const fire = async (target: { id: string; collect?: string[] }) => {
  const current = spec.value
  if (!current || disabled.value) return
  const names = target.collect ?? genUIFieldNames(current.root)
  const missing = genUIMissingRequired(current.root, names, state)
  if (missing.length) {
    for (const name of missing) invalid[name] = true
    return
  }
  const values: Record<string, GenUIValue> = {}
  for (const name of names) {
    const v = state[name]
    // Plain JSON copy — the reactive proxy must not leak into the payload.
    if (v !== undefined) values[name] = JSON.parse(JSON.stringify(v))
  }
  const action: GenUIAction = {
    surfaceId: current.surfaceId,
    actionId: target.id,
    values,
  }
  emit("action", action)
  if (!botChat) return
  firingId.value = target.id
  try {
    await botChat.sendUIAction(action)
  } finally {
    firingId.value = null
  }
}

provide(GenUIContextKey, {
  state,
  disabled,
  firingId,
  fire: (target) => void fire(target),
  invalid,
  submitFrom: (name) => {
    const root = spec.value?.root
    if (!root) return
    let target: { id: string; collect?: string[] } | undefined
    walkGenUI(root, (node) => {
      if (
        !target &&
        node.type === "button" &&
        (!node.action.collect || node.action.collect.includes(name))
      )
        target = node.action
    })
    if (target) void fire(target)
  },
  idPrefix: `genui-${useId()}`,
})

const wrapInCard = computed(() => spec.value?.root.type !== "card")
</script>

<template>
  <template v-if="spec">
    <p v-if="!isLatest" class="text-muted-foreground text-sm">
      {{
        spec.title
          ? t("ai.genui.updatedBelowTitled", { title: spec.title })
          : t("ai.genui.updatedBelow")
      }}
    </p>
    <!-- p-px: Card's ring-1 paints OUTSIDE its box, and the agent bubble
         (ghost: p-0 + overflow-hidden) would clip it flush at the edges. -->
    <div
      v-else
      class="@container w-full min-w-0 p-px"
      :data-surface-id="spec.surfaceId"
      :aria-busy="firing || undefined"
    >
      <GenUINode v-if="!wrapInCard" :node="spec.root" />
      <Card v-else class="w-full shadow-none">
        <CardHeader v-if="spec.title">
          <CardTitle>{{ spec.title }}</CardTitle>
        </CardHeader>
        <CardContent>
          <GenUINode :node="spec.root" />
        </CardContent>
      </Card>
    </div>
  </template>
</template>
