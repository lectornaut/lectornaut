<script lang="ts">
/** Host-provided stream of markdown deltas for one AI request. */
export type StreamEditorAI = (
  request: { instruction: string; selection: string; context: string },
  signal: AbortSignal
) => AsyncIterable<string>
</script>

<script lang="ts" setup>
import {
  IconArrowDownToLine,
  IconArrowUp,
  IconCheck,
  IconForward,
  IconLeaf,
  IconListCollapse,
  IconMaximize,
  IconMinimize,
  IconPenLine,
  IconRotateCcw,
  IconSparkles,
  IconSquare,
  IconX,
} from "@/data/icons"
import { showErrorToast } from "@/helpers/toast"
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  type Placement,
  type VirtualElement,
} from "@floating-ui/dom"
import {
  posToDOMRect,
  type JSONContent,
  type Editor as TiptapEditor,
} from "@tiptap/core"
import { DOMSerializer } from "@tiptap/pm/model"
import {
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { ListboxFilter } from "reka-ui"
import type { Component } from "vue"

const props = defineProps<{
  editor: TiptapEditor
  streamAi: StreamEditorAI
}>()

const { t } = useI18n()

interface MenuItem {
  id: string
  icon: Component
  labelKey: string
  run: () => void
}

/** What the model is told for each preset; the label is only for people. */
const PRESETS = {
  improve:
    "Improve the writing: clearer, more fluent and better structured. Keep the meaning and tone.",
  fix: "Fix spelling, grammar and punctuation. Change nothing else.",
  shorter: "Make it shorter and more concise, keeping the key points.",
  longer: "Make it longer, adding useful detail and depth in the same tone.",
  simplify: "Simplify the language so it is easy to read. Keep the meaning.",
  summarize: "Summarize it in a few sentences.",
  continue:
    "Continue writing from where the context ends, in the same voice. Do not repeat the context.",
} as const

const CONTEXT_CHARS = 4000
/** The server's caps (editorAi.ts); checked here so the error is clear. */
const SELECTION_MAX = 40_000
const INSTRUCTION_MAX = 2000

type Phase = "prompt" | "streaming" | "review"

const isOpen = ref(false)
const phase = ref<Phase>("prompt")
const prompt = ref("")
const result = ref("")
/** The text the request acts on, tracked through edits while open. */
const range = ref({ from: 0, to: 0 })
let lastRequest: { instruction: string; selection: string } | null = null
/** The prompt as typed, given back when a run ends with nothing to review. */
let typedPrompt = ""
let controller: AbortController | null = null

const hasSelection = computed(() => range.value.from !== range.value.to)

const serialize = (from: number, to: number) => {
  const content = props.editor.state.doc.slice(from, to).content.toJSON() as
    JSONContent[] | null
  return content?.length
    ? props.editor.markdown!.serialize({ type: "doc", content }).trim()
    : ""
}

const context = () => serialize(0, range.value.from).slice(-CONTEXT_CHARS)

const run = async (instruction: string, selection: string) => {
  if (selection.length > SELECTION_MAX) {
    showErrorToast(
      t("components.textEditor.ai.tooLong"),
      t("components.textEditor.ai.tooLongDescription")
    )
    return
  }
  controller?.abort()
  const current = new AbortController()
  controller = current
  lastRequest = { instruction, selection }
  typedPrompt = prompt.value
  phase.value = "streaming"
  result.value = ""
  prompt.value = ""
  try {
    for await (const delta of props.streamAi(
      { instruction, selection, context: context() },
      current.signal
    )) {
      if (current.signal.aborted) break
      result.value += delta
    }
  } catch (error) {
    if (current.signal.aborted) return
    showErrorToast(
      t("components.textEditor.ai.failed"),
      (error as Error).message
    )
    settle()
    return
  }
  if (controller !== current) return
  controller = null
  settle()
}

/** Review what arrived; with nothing, give the prompt back to retry as typed. */
const settle = () => {
  phase.value = result.value.trim() ? "review" : "prompt"
  if (phase.value === "prompt") prompt.value = typedPrompt
}

const runPreset = (instruction: string) =>
  void run(instruction, serialize(range.value.from, range.value.to))

const stop = () => {
  controller?.abort()
  controller = null
  settle()
}

const parseBlocks = (): JSONContent[] =>
  props.editor.markdown!.parse(result.value).content ?? []

/**
 * The draft as nodes to put at the target. One paragraph landing inside a
 * non-empty text block goes in as its inline content, so a rewritten phrase
 * stays in its sentence instead of splitting the paragraph. The preview and
 * Accept share this, so what is shown is what lands.
 */
const replacement = (): { inline: boolean; content: JSONContent[] } => {
  const blocks = parseBlocks()
  const only = blocks.length === 1 ? blocks[0] : null
  const { doc } = props.editor.state
  const $from = doc.resolve(range.value.from)
  const inline =
    only?.type === "paragraph" &&
    $from.sameParent(doc.resolve(range.value.to)) &&
    $from.parent.isTextblock &&
    $from.parent.content.size > 0
  return inline
    ? { inline, content: only.content ?? [] }
    : { inline: false, content: blocks }
}

/** After the top-level block holding `pos` (where block content can go). */
const blockEnd = (pos: number) => {
  const $pos = props.editor.state.doc.resolve(pos)
  return $pos.depth ? $pos.after(1) : pos
}

const accept = () => {
  props.editor
    .chain()
    .focus()
    .insertContentAt(range.value, replacement().content)
    .run()
  close(false)
}

const insertBelow = () => {
  props.editor
    .chain()
    .focus()
    .insertContentAt(blockEnd(range.value.to), parseBlocks())
    .run()
  close(false)
}

// Inline diff: the target struck through, the draft drawn after it. Both are
// decorations, so nothing reaches the doc (or collab peers) until Accept.
const diffKey = new PluginKey<DecorationSet>("ai-diff")
const diffPlugin = new Plugin<DecorationSet>({
  key: diffKey,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, set) =>
      (tr.getMeta(diffKey) as DecorationSet | undefined) ??
      set.map(tr.mapping, tr.doc),
  },
  props: { decorations: (state) => diffKey.getState(state) },
})
onMounted(() => props.editor.registerPlugin(diffPlugin))
onBeforeUnmount(() => {
  if (!props.editor.isDestroyed) props.editor.unregisterPlugin(diffKey)
})

/** The drawn draft, so the panel can sit below it. */
let draftElement: HTMLElement | null = null

const draftDecorations = (): Decoration[] => {
  const { from, to } = range.value
  const { schema } = props.editor
  const { inline, content } = replacement()
  const element = document.createElement(inline ? "span" : "div")
  element.className = "ai-diff-added"
  try {
    const fragment = schema.nodeFromJSON(
      inline ? { type: "paragraph", content } : { type: "doc", content }
    ).content
    element.append(DOMSerializer.fromSchema(schema).serializeFragment(fragment))
  } catch {
    // Mid-stream markdown that doesn't map to this schema yet: show it raw.
    element.textContent = result.value
  }
  draftElement = element
  return [
    ...(from !== to
      ? [Decoration.inline(from, to, { class: "ai-diff-removed" })]
      : []),
    Decoration.widget(inline ? to : blockEnd(to), element, {
      side: 1,
      ignoreSelection: true,
    }),
  ]
}

let reposition: (() => void) | null = null

watch([isOpen, phase, result], ([openNow]) => {
  const { editor } = props
  if (editor.isDestroyed) return
  draftElement = null
  const show = openNow && phase.value !== "prompt" && result.value.trim()
  const { state } = editor
  // The struck target replaces the selection highlight while a draft shows.
  const tr = state.tr.setMeta(
    diffKey,
    show
      ? DecorationSet.create(state.doc, draftDecorations())
      : DecorationSet.empty
  )
  if (show && !state.selection.empty) {
    tr.setSelection(TextSelection.create(state.doc, range.value.to))
  }
  editor.view.dispatch(tr)
  nextTick(() => reposition?.())
})

const promptItems = computed<MenuItem[]>(() => {
  if (!hasSelection.value) {
    return range.value.from > 1
      ? [
          {
            id: "continue",
            icon: IconForward,
            labelKey: "components.textEditor.ai.continue",
            run: () => void run(PRESETS.continue, ""),
          },
        ]
      : []
  }
  return (
    [
      ["improve", IconPenLine],
      ["fix", IconCheck],
      ["shorter", IconMinimize],
      ["longer", IconMaximize],
      ["simplify", IconLeaf],
      ["summarize", IconListCollapse],
    ] as const
  ).map(([id, icon]) => ({
    id,
    icon,
    labelKey: `components.textEditor.ai.${id}`,
    run: () => runPreset(PRESETS[id]),
  }))
})

const reviewItems = computed<MenuItem[]>(() => [
  {
    id: "accept",
    icon: IconCheck,
    labelKey: hasSelection.value
      ? "components.textEditor.ai.replace"
      : "components.textEditor.ai.insert",
    run: accept,
  },
  ...(hasSelection.value
    ? [
        {
          id: "insert-below",
          icon: IconArrowDownToLine,
          labelKey: "components.textEditor.ai.insertBelow",
          run: insertBelow,
        },
      ]
    : []),
  {
    id: "retry",
    icon: IconRotateCcw,
    labelKey: "components.textEditor.ai.retry",
    run: () =>
      lastRequest && void run(lastRequest.instruction, lastRequest.selection),
  },
  {
    id: "discard",
    icon: IconX,
    labelKey: "components.textEditor.ai.discard",
    run: () => close(true),
  },
])

// Typing filters the list; text that matches nothing is sent as the prompt.
const items = computed(() => {
  const list = phase.value === "review" ? reviewItems.value : promptItems.value
  const query = prompt.value.trim().toLowerCase()
  return query
    ? list.filter((item) => t(item.labelKey).toLowerCase().includes(query))
    : list
})

const submit = () => {
  const instruction = prompt.value.trim()
  if (!instruction || items.value.length) return
  // In review a typed prompt refines the draft rather than the original.
  void run(
    instruction,
    phase.value === "review"
      ? result.value
      : serialize(range.value.from, range.value.to)
  )
}

// Keep the target range on the same text while others (or collab peers) edit.
const mapRange = ({ transaction }: { transaction: Transaction }) => {
  if (!transaction.docChanged) return
  const { mapping } = transaction
  const { from, to } = range.value
  // A caret stays one point. A selection shrinks inward on edits at its
  // edges, but never past itself (opposite biases would invert a caret).
  if (from === to) {
    const at = mapping.map(from, -1)
    range.value = { from: at, to: at }
    return
  }
  const mappedFrom = mapping.map(from, 1)
  range.value = {
    from: mappedFrom,
    to: Math.max(mappedFrom, mapping.map(to, -1)),
  }
}

const open = () => {
  if (!props.editor.isEditable) return
  const { from, to } = props.editor.state.selection
  range.value = { from, to }
  phase.value = "prompt"
  prompt.value = ""
  result.value = ""
  isOpen.value = true
  props.editor.on("transaction", mapRange)
}

const close = (restoreSelection: boolean) => {
  controller?.abort()
  controller = null
  isOpen.value = false
  props.editor.off("transaction", mapRange)
  if (restoreSelection && !props.editor.isDestroyed) {
    props.editor.chain().focus().setTextSelection(range.value).run()
  }
}

onBeforeUnmount(() => close(false))

/** Opens straight into drafting a continuation of the text above the caret. */
const continueWriting = () => {
  open()
  if (isOpen.value) void run(PRESETS.continue, "")
}

defineExpose({ open, continueWriting, isOpen })

const floating = useTemplateRef<HTMLElement>("floating")
const position = ref({ left: "0px", top: "0px", width: "0px" })

// Spans the editor's text column under the target, like the block it edits.
// Picks below/above once per open, by room, so filtering or a growing draft
// never makes it jump sides; follows scroll and resize.
watch(
  [isOpen, floating],
  ([openNow, el], _, onCleanup) => {
    if (!openNow || !el) return
    const dom = props.editor.view.dom
    const column = () => {
      const box = dom.getBoundingClientRect()
      const style = getComputedStyle(dom)
      const left = box.left + parseFloat(style.paddingLeft)
      const width = box.right - parseFloat(style.paddingRight) - left
      return { left, width }
    }
    const reference: VirtualElement = {
      getBoundingClientRect: () => {
        const { left, width } = column()
        const target = posToDOMRect(
          props.editor.view,
          range.value.from,
          range.value.to
        )
        const draft = draftElement?.isConnected
          ? draftElement.getBoundingClientRect()
          : target
        const top = Math.min(target.top, draft.top)
        const bottom = Math.max(target.bottom, draft.bottom)
        return new DOMRect(left, top, width, bottom - top)
      },
      contextElement: dom,
    }
    let side: Placement | null = null
    const update = () =>
      void computePosition(reference, el, {
        strategy: "fixed",
        placement: side ?? "bottom-start",
        middleware: [
          offset(8),
          ...(side ? [] : [flip({ padding: 8 })]),
          shift({ padding: 8 }),
        ],
      }).then(({ x, y, placement }) => {
        side ??= placement
        position.value = {
          left: `${x}px`,
          top: `${y}px`,
          width: `${column().width}px`,
        }
      })
    reposition = update
    const stop = autoUpdate(reference, el, update)
    onCleanup(() => {
      stop()
      reposition = null
    })
  },
  { flush: "post" }
)

// The input is the panel's only focus target; return to it as each phase
// ends, and highlight the first action (Home) so Enter takes it.
watch(phase, () =>
  nextTick(() => {
    const input = floating.value?.querySelector("input")
    input?.focus()
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }))
  })
)

onClickOutside(floating, () => isOpen.value && close(false))
</script>

<template>
  <div
    v-if="isOpen"
    ref="floating"
    class="fixed z-50 flex max-w-[calc(100vw-1rem)] flex-col gap-2"
    :style="position"
    @keydown.esc.prevent.stop="close(true)"
  >
    <Command
      :aria-label="t('components.textEditor.ai.label')"
      class="ring-foreground/5 dark:ring-foreground/10 h-auto shadow-lg ring-1 [--radius-command:var(--radius-overlay)]"
    >
      <form
        class="flex items-center gap-2 py-1.5 pr-1.5 pl-3"
        @submit.prevent="submit"
      >
        <IconSparkles
          class="text-muted-foreground shrink-0"
          :class="phase === 'streaming' && 'animate-pulse'"
        />
        <ListboxFilter
          v-model="prompt"
          auto-focus
          :maxlength="INSTRUCTION_MAX"
          :readonly="phase === 'streaming'"
          :placeholder="
            phase === 'streaming'
              ? t('components.textEditor.ai.writing')
              : phase === 'review'
                ? t('components.textEditor.ai.refinePlaceholder')
                : t('components.textEditor.ai.placeholder')
          "
          class="placeholder:text-muted-foreground h-9 min-w-0 flex-1 bg-transparent text-sm outline-hidden read-only:cursor-default"
        />
        <Button
          v-if="phase === 'streaming'"
          type="button"
          size="icon-sm"
          variant="ghost"
          :aria-label="t('components.textEditor.ai.stop')"
          :title="t('components.textEditor.ai.stop')"
          @click="stop"
        >
          <IconSquare weight="fill" />
        </Button>
        <Button
          v-else
          type="submit"
          size="icon-sm"
          :disabled="!prompt.trim() || items.length > 0"
          :aria-label="t('components.textEditor.ai.send')"
          :title="t('components.textEditor.ai.send')"
        >
          <IconArrowUp />
        </Button>
      </form>

      <CommandList v-if="phase !== 'streaming' && items.length">
        <CommandSeparator />
        <CommandGroup class="p-1">
          <CommandItem
            v-for="item in items"
            :key="item.id"
            :value="item.id"
            class="data-highlighted:bg-muted data-highlighted:text-foreground data-highlighted:**:[svg]:text-foreground gap-3"
            @select="item.run()"
          >
            <component :is="item.icon" class="text-muted-foreground" />
            {{ t(item.labelKey) }}
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  </div>
</template>

<style>
/* Inline diff decorations live in ProseMirror's DOM, so this stays unscoped. */
.tiptap .ai-diff-removed {
  color: var(--muted-foreground);
  text-decoration: line-through;
  text-decoration-color: color-mix(
    in oklab,
    var(--destructive) 70%,
    transparent
  );
  background: color-mix(in oklab, var(--destructive) 8%, transparent);
  border-radius: 0.2em;
  box-decoration-break: clone;
}

.tiptap .ai-diff-added {
  background: color-mix(in oklab, var(--color-green-500) 16%, transparent);
  border-radius: 0.2em;
  box-decoration-break: clone;
}

.tiptap span.ai-diff-added {
  margin-inline-start: 0.25em;
}

.tiptap div.ai-diff-added {
  padding: 0.5rem 0.75rem;
  border-radius: var(--block-radius);
}

/* The tint is the block's edge, so its content's outer margins only pad it. */
.tiptap div.ai-diff-added > :first-child {
  margin-top: 0;
}

.tiptap div.ai-diff-added > :last-child {
  margin-bottom: 0;
}
</style>
