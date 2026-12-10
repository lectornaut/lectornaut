<script lang="ts" setup>
/**
 * BotThinkingBlock — renders `<thinking>…</thinking>` blocks the model
 * may emit when reasoning before its answer. It's wired up in two
 * halves, BOTH required and both scoped to the `chat` surface:
 *   1. `registerMarkdownOverrides.ts` maps the `thinking` tag → this
 *      component via `setCustomComponents("chat", …)`.
 *   2. `AppMarkdown.vue` allow-lists `thinking` for parsing via its
 *      `custom-html-tags` prop (chat surface only).
 *
 * markstream hands a custom tag to its component as a `node` prop whose
 * `content` is the inner Markdown STRING — not a pre-rendered default
 * slot. So we render `node.content` through a nested `AppMarkdown` on the
 * same `chat` surface (which re-applies the chat overrides, the `safe`
 * HTML policy, the theme, and the `thinking` allowlist) inside a
 * collapsed-by-default disclosure — keeping reasoning out of the way
 * without hiding it.
 *
 * Follows the AI Elements Reasoning pattern on the shared Trace components:
 * while the tag is still streaming (markstream sets `node.loading` until
 * the closing `</thinking>` arrives or the message turns `final`) the row
 * shimmers "Thinking..." and stays open so the reasoning reads live; once
 * it closes the row collapses to "Reasoning". A click by the member wins
 * over both — after that the disclosure is theirs. With no text yet it's
 * a plain row with nothing to expand.
 *
 * Done, the title reads "Thought for Ns": from the tag's `seconds` attribute
 * on a saved turn (the server times the reasoning stream), else timed here
 * while it streamed. An old turn with neither stays "Reasoning".
 */

import { IconBrain } from "@/data/icons"

const props = defineProps<{
  /** Custom-tag node from markstream; `content` is the inner Markdown. */
  node: { content?: string; loading?: boolean; attrs?: [string, string][] }
  /** Scope key forwarded by the parent renderer (always "chat" here). */
  customId?: string
}>()

const { t } = useI18n()

const reasoning = computed(() => props.node?.content?.trim() ?? "")
const streaming = computed(() => props.node?.loading === true)

// Live fallback: time the stream this block watched from its start.
const startedAt = streaming.value ? Date.now() : null
const timedSeconds = ref<number | null>(null)
watch(streaming, (now) => {
  if (!now && startedAt !== null && timedSeconds.value === null) {
    timedSeconds.value = Math.max(
      1,
      Math.round((Date.now() - startedAt) / 1000)
    )
  }
})
const seconds = computed(() => {
  const attr = Number(
    props.node?.attrs?.find(([key]) => key === "seconds")?.[1]
  )
  return attr > 0 ? attr : timedSeconds.value
})
const title = computed(() => {
  if (streaming.value) return t("ai.thinking")
  if (seconds.value) return t("ai.thoughtFor", seconds.value)
  return t("ai.reasoning")
})

// null = follow the stream; a boolean = the member's own choice.
const userOpen = ref<boolean | null>(null)
const open = computed({
  get: () => userOpen.value ?? streaming.value,
  set: (value: boolean) => {
    userOpen.value = value
  },
})
</script>

<template>
  <Trace class="bot-thinking-block">
    <TraceLine v-if="!reasoning" :status="streaming ? 'running' : undefined">
      <TraceIcon>
        <IconBrain />
      </TraceIcon>
      <TraceTitle>
        {{ title }}
      </TraceTitle>
    </TraceLine>
    <TraceCollapsible v-else v-model:open="open">
      <TraceCollapsibleTrigger>
        <TraceLine :status="streaming ? 'running' : undefined">
          <TraceIcon>
            <IconBrain />
          </TraceIcon>
          <TraceTitle>
            {{ title }}
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent class="select-auto">
        <AppMarkdown surface="chat" :content="reasoning" :final="!streaming" />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </Trace>
</template>
