<script setup lang="ts">
// Composer input that renders markdown as you type (Tiptap + the official
// Markdown extension) while the v-model stays a markdown string, so every
// caller of the old textarea (send, edit prefill, dictation, tool prompts)
// keeps reading and writing plain markdown.
import { CodeBlockShiki } from "@/components/editors/text/extensions/codeBlockShiki"
import type { Editor } from "@tiptap/core"
import Image from "@tiptap/extension-image"
import { TableKit } from "@tiptap/extension-table"
import { Placeholder } from "@tiptap/extensions/placeholder"
import { Markdown } from "@tiptap/markdown"
import StarterKit from "@tiptap/starter-kit"
import { EditorContent, useEditor } from "@tiptap/vue-3"
import { onBeforeUnmount, watch } from "vue"

const props = defineProps<{
  placeholder?: string
  disabled?: boolean
}>()
const emit = defineEmits<{ submit: [] }>()
const model = defineModel<string>({ default: "" })

// The last markdown this editor produced, so an echo of our own update
// through v-model doesn't re-parse and reset the caret.
let lastEmitted = model.value

// Loads markdown into the editor. Anything the schema still can't hold makes
// Tiptap reject the WHOLE document (an empty composer, e.g. an edit prefill),
// so that case falls back to the raw text: shown unformatted, never dropped.
const load = (current: Editor, value: string) => {
  lastEmitted = value
  current.commands.setContent(value, {
    contentType: "markdown",
    emitUpdate: false,
  })
  // Unfocused (e.g. the edit banner's X took focus, then unmounted): the
  // browser's selection still points at the nodes just replaced, collapses
  // onto the editor root, and Chrome paints a stray caret at its corner.
  // Drop it; the next focus places a fresh caret.
  const selection = window.getSelection()
  if (
    !current.isFocused &&
    current.view.dom.contains(selection?.anchorNode ?? null)
  ) {
    selection?.removeAllRanges()
  }
  if (!value.trim() || !current.isEmpty) return
  current.commands.setContent(
    {
      type: "doc",
      content: value
        .split(/\n{2,}/)
        .filter((text) => text.trim())
        .map((text) => ({
          type: "paragraph",
          content: [{ type: "text", text }],
        })),
    },
    { emitUpdate: false }
  )
}

const editor = useEditor({
  editable: !props.disabled,
  extensions: [
    // Same blocks a message bubble can show, so edit prefills keep them.
    // Code blocks: the doc editor's Shiki block (same theme + language picker
    // as every other code surface) in place of StarterKit's plain one.
    StarterKit.configure({ codeBlock: false }),
    CodeBlockShiki,
    TableKit,
    Image,
    Markdown,
    Placeholder.configure({ placeholder: () => props.placeholder ?? "" }),
  ],
  editorProps: {
    attributes: {
      "data-slot": "input-group-control",
      "aria-multiline": "true",
      role: "textbox",
      class:
        "composer-input prose prose-sm dark:prose-invert max-w-none max-h-64 w-full flex-1 overflow-y-auto px-[9px] pt-[9px] pb-[6px] group-has-[>[data-align=block-start]]/input-group:pt-[6px] text-base outline-none md:text-sm",
    },
    // Enter sends, Shift+Enter breaks the line (same as the old textarea).
    // These props run BEFORE extension keymaps and input rules, so Enter is
    // handed back to Tiptap where it builds a code block: inside one (new
    // line; triple Enter exits) and on a "```lang" line (the fence rule).
    handleKeyDown: (view, event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) {
        return false
      }
      const { $from } = view.state.selection
      if (
        $from.parent.type.name === "codeBlock" ||
        /^```([a-z]+)?$/.test($from.parent.textContent)
      ) {
        return false
      }
      event.preventDefault()
      emit("submit")
      return true
    },
    // The value is markdown, so plain-text pastes are parsed as markdown
    // (rich HTML pastes and pastes inside code keep ProseMirror's handling).
    handlePaste: (_view, event) => {
      const current = editor.value
      const data = event.clipboardData
      if (!current || !data || data.types.includes("text/html")) return false
      if (current.isActive("codeBlock")) return false
      return current.commands.insertContent(data.getData("text/plain"), {
        contentType: "markdown",
      })
    },
  },
  // The editor is created on mount: load the value as it is THEN (a draft or
  // edit prefill may have landed between setup and mount).
  onCreate: ({ editor: current }) => load(current, model.value),
  onUpdate: ({ editor: current }) => {
    lastEmitted = current.isEmpty ? "" : current.getMarkdown().trimEnd()
    model.value = lastEmitted
  },
})

watch(model, (value) => {
  if (editor.value && value !== lastEmitted) load(editor.value, value)
})

watch(
  () => props.disabled,
  (disabled) => editor.value?.setEditable(!disabled, false)
)

onBeforeUnmount(() => editor.value?.destroy())

defineExpose({
  focus: () => editor.value?.commands.focus("end"),
  /** Inserts literal text at the caret (replacing any selection) and focuses. */
  insertText: (text: string) =>
    editor.value?.chain().focus().insertContent({ type: "text", text }).run(),
})
</script>

<template>
  <EditorContent :editor="editor" class="flex min-w-0 flex-1 self-stretch" />
</template>

<style scoped>
/* Prose brings its own slate palette and literal backticks around inline
   code; the composer stays on the app's foreground like the old textarea. */
:deep(.composer-input) {
  --tw-prose-body: var(--color-foreground);
  --tw-prose-bold: var(--color-foreground);
  --tw-prose-code: var(--color-foreground);
  --tw-prose-bullets: var(--color-muted-foreground);
  --tw-prose-counters: var(--color-muted-foreground);
  --tw-prose-quotes: var(--color-foreground);
  --tw-prose-invert-body: var(--color-foreground);
  --tw-prose-invert-bold: var(--color-foreground);
  --tw-prose-invert-code: var(--color-foreground);
  --tw-prose-invert-bullets: var(--color-muted-foreground);
  --tw-prose-invert-counters: var(--color-muted-foreground);
  --tw-prose-invert-quotes: var(--color-foreground);
}
:deep(.composer-input code::before),
:deep(.composer-input code::after) {
  content: none;
}
/* The doc editor's code block brings 1.25rem margins; in an 8rem-tall
   composer that is mostly air. Kept above the first/last-child rules so a
   block at either edge still sits flush. */
:deep(.composer-input .code-block) {
  margin-block: 0.5em;
  /* Same corner as the bubble's markstream block (`rounded-lg` there is its
     `--ms-radius: .5rem` = our `--radius-md`), not the doc editor's
     page-level `rounded-surface`. */
  border-radius: var(--radius-md);
}
:deep(.composer-input) > :first-child {
  margin-top: 0;
}
:deep(.composer-input) > :last-child {
  margin-bottom: 0;
}
:deep(.composer-input p) {
  margin-block: 0.25em;
}
:deep(.composer-input[contenteditable="false"]) {
  cursor: not-allowed;
  opacity: 0.5;
}
:deep(.composer-input p.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
  color: var(--color-muted-foreground);
}
</style>
