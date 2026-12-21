<script lang="ts" setup>
import { IconChevronDown, IconChevronUp, IconX } from "@/data/icons"
import type { Editor } from "@tiptap/core"

/**
 * Find (and, when editable, replace) for the official FindAndReplace
 * extension. Enter / Shift+Enter step through matches, Esc closes and hands
 * the caret back to the text at the current match.
 */
const props = defineProps<{
  editor: Editor
  readOnly: boolean
  /** Seed term (the selected text when the bar opened). */
  initialTerm: string
}>()

const emit = defineEmits<{ (e: "close"): void }>()

const { t } = useI18n()

const term = ref(props.initialTerm)
const replaceTerm = ref("")
const caseSensitive = ref(false)
const count = ref(0)
const current = ref<number | null>(null)

const findInput = useTemplateRef<{ $el: HTMLInputElement } | HTMLInputElement>(
  "findInput"
)

const syncResults = () => {
  const storage = props.editor.storage.findAndReplace
  count.value = storage.results.length
  current.value = storage.currentIndex
}

// The extension's `scrollIntoView` scrolls from the DOM selection, which sits
// in this bar's input, so the editor's scroller never moves: bring the
// current match into view here, centred only when it's off screen.
watch(current, () =>
  requestAnimationFrame(() => {
    const match = props.editor.view.dom.querySelector(
      ".find-and-replace-result-current"
    )
    const rect = match?.getBoundingClientRect()
    if (rect && (rect.top < 96 || rect.bottom > window.innerHeight - 48)) {
      match?.scrollIntoView({ block: "center" })
    }
  })
)

watch(term, (value) => props.editor.commands.setSearchTerm(value), {
  immediate: true,
})
watch(replaceTerm, (value) => props.editor.commands.setReplaceTerm(value))
watch(caseSensitive, (value) => props.editor.commands.setCaseSensitive(value))

const findInputEl = () => {
  const input = findInput.value
  return input instanceof HTMLInputElement ? input : input?.$el
}

onMounted(() => {
  props.editor.on("transaction", syncResults)
  findInputEl()?.focus()
  findInputEl()?.select()
})

// The buttons disable once nothing is left to replace, which would drop
// focus to <body> (and Esc with it); keep it in the bar.
const replace = (all: boolean) => {
  if (all) props.editor.commands.replaceAll()
  else props.editor.commands.replace()
  nextTick(() => {
    if (!count.value) findInputEl()?.focus()
  })
}

onBeforeUnmount(() => {
  props.editor.off("transaction", syncResults)
  if (!props.editor.isDestroyed) props.editor.commands.clearSearch()
})

const step = (dir: 1 | -1) => {
  if (!count.value) return
  if (dir > 0) props.editor.commands.goToNextResult()
  else props.editor.commands.goToPreviousResult()
}

const close = () => {
  emit("close")
  props.editor.commands.focus()
}

const onFindKeydown = (event: KeyboardEvent) => {
  if (event.key === "Enter") {
    event.preventDefault()
    step(event.shiftKey ? -1 : 1)
  }
}

const status = computed(() =>
  !term.value
    ? ""
    : count.value
      ? t("components.textEditor.find.position", {
          current: (current.value ?? -1) + 1 || "–",
          total: count.value,
        })
      : t("components.textEditor.find.noResults")
)
</script>

<template>
  <div
    role="search"
    :aria-label="t('components.textEditor.find.label')"
    class="bg-popover text-popover-foreground cn-menu-translucent ring-foreground/5 dark:ring-foreground/10 pointer-events-auto absolute top-2 right-2 flex w-[22rem] max-w-[calc(100%-1rem)] flex-col gap-1 rounded-2xl p-1.5 shadow-lg ring-1"
    @keydown.esc.stop.prevent="close"
  >
    <div class="flex items-center gap-1">
      <Input
        ref="findInput"
        v-model="term"
        class="h-8 min-w-0 flex-1"
        :placeholder="t('components.textEditor.find.findPlaceholder')"
        :aria-label="t('components.textEditor.find.findPlaceholder')"
        @keydown="onFindKeydown"
      />
      <span
        class="text-muted-foreground min-w-12 text-center text-xs tabular-nums"
        aria-live="polite"
      >
        {{ status }}
      </span>
      <Toggle
        v-model="caseSensitive"
        size="sm"
        class="aspect-square px-0 text-xs font-medium"
        :aria-label="t('components.textEditor.find.matchCase')"
        :title="t('components.textEditor.find.matchCase')"
      >
        Aa
      </Toggle>
      <Button
        variant="ghost"
        size="icon-sm"
        :disabled="!count"
        :aria-label="t('components.textEditor.find.previous')"
        :title="t('components.textEditor.find.previous')"
        @click="step(-1)"
      >
        <IconChevronUp />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        :disabled="!count"
        :aria-label="t('components.textEditor.find.next')"
        :title="t('components.textEditor.find.next')"
        @click="step(1)"
      >
        <IconChevronDown />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        :aria-label="t('components.textEditor.find.close')"
        :title="t('components.textEditor.find.close')"
        @click="close"
      >
        <IconX />
      </Button>
    </div>
    <div v-if="!readOnly" class="flex items-center gap-1">
      <Input
        v-model="replaceTerm"
        class="h-8 min-w-0 flex-1"
        :placeholder="t('components.textEditor.find.replacePlaceholder')"
        :aria-label="t('components.textEditor.find.replacePlaceholder')"
        @keydown.enter.prevent="replace(false)"
      />
      <Button
        variant="ghost"
        size="sm"
        :disabled="!count"
        @click="replace(false)"
      >
        {{ t("components.textEditor.find.replace") }}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        :disabled="!count"
        @click="replace(true)"
      >
        {{ t("components.textEditor.find.replaceAll") }}
      </Button>
    </div>
  </div>
</template>
