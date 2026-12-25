<script lang="ts" setup>
import { type ColorOption } from "@/components/editors/text/components/TextEditorColorPicker.vue"
import TextEditorCallout from "@/components/editors/text/components/TextEditorCallout.vue"
import TextEditorEmbed from "@/components/editors/text/components/TextEditorEmbed.vue"
import { CellSelectionEdges } from "@/components/editors/text/extensions/cellSelectionEdges"
import { Callout } from "@lectornaut/shared/callout"
import { EMBED_WIDTHS, Embed, safeEmbedSrc } from "@lectornaut/shared/embed"
import { CodeBlockShiki } from "@/components/editors/text/extensions/codeBlockShiki"
import { healEmojiShortcodes } from "@/components/editors/text/extensions/emojiHealing"
import {
  createMentionSuggestion,
  type MentionCandidate,
  type MentionPanelState,
} from "@/components/editors/text/extensions/mentionSuggestion"
import {
  createEmojiSuggestion,
  type EmojiPanelState,
} from "@/components/editors/text/extensions/emojiSuggestion"
import {
  embedRows,
  embedRowsPlugin,
} from "@/components/editors/text/extensions/embedRows"
import {
  createSlashCommandExtension,
  type SlashCommandItem,
  type SlashCommandPanelState,
} from "@/components/editors/text/extensions/slashCommand"
import TextEditorAIMenu, {
  type StreamEditorAI,
} from "@/components/editors/text/components/TextEditorAIMenu.vue"
import { copyText } from "@/composables/useCopy"
import { useTiptapCollab } from "@/composables/useTiptapCollab"
import {
  IconALargeSmall,
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconBold,
  IconBot,
  IconBraces,
  IconChevronDown,
  IconCode,
  IconGripVertical,
  IconHeading1,
  IconHeading2,
  IconHeading3,
  IconHighlighter,
  IconFile,
  IconInfo,
  IconPencil,
  IconItalic,
  IconLink,
  IconLink2,
  IconList,
  IconListChecks,
  IconListCollapse,
  IconListOrdered,
  IconMinus,
  IconPaintBucket,
  IconPalette,
  IconQuote,
  IconSigma,
  IconForward,
  IconSparkles,
  IconSquareSigma,
  IconStrikethrough,
  IconTable,
  IconText,
  IconUnderline,
  IconUnlink,
  IconUserRound,
} from "@/data/icons"
import { useMembershipStore } from "@/stores/membershipStore"
import { isAgentMembership } from "@/types/membership"
import { accents } from "@/helpers/defaults"
import {
  showErrorToast,
  showSuccessToast,
  TOAST_DURATION,
} from "@/helpers/toast"
import {
  createTiptapEditorAdapter,
  type CollabEditorAdapter,
} from "@/utils/collab/editorAdapter"
import { seedDocument } from "@/utils/collab/seed"
import {
  isTextSelection,
  posToDOMRect,
  type JSONContent,
  type Editor as TiptapEditor,
} from "@tiptap/core"
import { isChangeOrigin } from "@tiptap/extension-collaboration"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import {
  NodeSelection,
  Selection as PmSelection,
  TextSelection,
  type EditorState,
} from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap"
import { TIPTAP_COLLAB_FIELD } from "@/composables/useTiptapCollab"
import {
  Details,
  DetailsContent,
  DetailsSummary,
} from "@tiptap/extension-details"
import { DragHandle } from "@tiptap/extension-drag-handle-vue-3"
import { Emoji, emojis } from "@tiptap/extension-emoji"
import { FileHandler } from "@tiptap/extension-file-handler"
import { FindAndReplace } from "@tiptap/extension-find-and-replace"
import { Mention } from "@tiptap/extension-mention"
import Highlight from "@tiptap/extension-highlight"
import { TaskItem } from "@tiptap/extension-list/task-item"
import { TaskList } from "@tiptap/extension-list/task-list"
import { Mathematics, migrateMathStrings } from "@tiptap/extension-mathematics"
import Subscript from "@tiptap/extension-subscript"
import Superscript from "@tiptap/extension-superscript"
import TextAlign from "@tiptap/extension-text-align"
import {
  TableOfContents,
  getHierarchicalIndexes,
  type TableOfContentData,
  type TableOfContentsStorage,
} from "@tiptap/extension-table-of-contents"
import { TableCell } from "@tiptap/extension-table/cell"
import { TableHeader } from "@tiptap/extension-table/header"
import { TableRow } from "@tiptap/extension-table/row"
import { Table } from "@tiptap/extension-table/table"
import { TextStyle } from "@tiptap/extension-text-style"
import { BackgroundColor } from "@tiptap/extension-text-style/background-color"
import { Color } from "@tiptap/extension-text-style/color"
import { FontFamily } from "@tiptap/extension-text-style/font-family"
import { FontSize } from "@tiptap/extension-text-style/font-size"
import { LineHeight } from "@tiptap/extension-text-style/line-height"
import Typography from "@tiptap/extension-typography"
import { UniqueID } from "@tiptap/extension-unique-id"
import { CharacterCount } from "@tiptap/extensions/character-count"
import { Placeholder } from "@tiptap/extensions/placeholder"
import { Markdown } from "@tiptap/markdown"
import { Selection } from "@tiptap/extensions/selection"
import StarterKit from "@tiptap/starter-kit"
import { EditorContent, useEditor, VueNodeViewRenderer } from "@tiptap/vue-3"
import { BubbleMenu, FloatingMenu } from "@tiptap/vue-3/menus"
import { storeToRefs } from "pinia"
import type { DocumentStats } from "@/types/nodes"
import type { Component } from "vue"
import type { Awareness } from "y-protocols/awareness"
import type { Doc as YDoc } from "yjs"

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    modelValue?: string
    readOnly?: boolean
    collaborationDoc?: YDoc | null
    collaborationAwareness?: Awareness | null
    /**
     * Fill an empty collaborative document from `modelValue`. Off when the
     * document was restored from a draft: empty then means someone emptied it.
     */
    seedEmptyDoc?: boolean
    /**
     * Whether THIS client is the elected applier for server-relayed agent edits.
     * Read by the editor's {@link CollabEditorAdapter} so a non-applier's
     * `applyAgentEdit` stays a no-op (it receives the edit through the mesh).
     */
    applierStatus?: (() => boolean) | null
    /**
     * Uploads a dropped/pasted image and resolves to a permanent https URL.
     * Provided by the host page (which knows the node context); when absent,
     * drag-drop/paste image upload is disabled. Never inline base64 here —
     * doc content lives in a Firestore document with a 1 MB cap.
     */
    uploadFile?: ((file: File) => Promise<string>) | null
    /**
     * Selector of a non-scrolling, positioned layer over the editor's pane.
     * The TOC rail teleports there and pins to its left edge with plain CSS;
     * without one it renders inline.
     */
    tocTarget?: string | null
    /**
     * Streams an AI edit (Ask AI menu). Provided by the host page, which knows
     * the team/workspace; when absent the AI toolkit is hidden.
     */
    streamAi?: StreamEditorAI | null
  }>(),
  {
    modelValue: "",
    readOnly: false,
    collaborationDoc: null,
    collaborationAwareness: null,
    seedEmptyDoc: true,
    applierStatus: null,
    uploadFile: null,
    tocTarget: null,
    streamAi: null,
  }
)

const emit = defineEmits<{
  (e: "update:modelValue", value: string): void
  /**
   * Fired once, right after the editor is created, with the editor's canonical
   * serialization of the content it just loaded. The persisted `content` (e.g.
   * an agent edit stored as `markdownToTiptapJson` output) need not match this
   * canonical form byte-for-byte, so the parent adopts it as the dirty baseline
   * to avoid a freshly opened doc looking "unsaved" with no user input.
   */
  (e: "baseline", value: string): void
  /**
   * Fired with the editor's {@link CollabEditorAdapter} once the editor is
   * created (and `null` on teardown). The page registers it with
   * `useCollabPage`, which applies live agent edits through it — the editor no
   * longer reaches into the Y.XmlFragment itself.
   */
  (e: "adapter", adapter: CollabEditorAdapter | null): void
  /** The document's live counts, for the page's Details tab. */
  (e: "stats", stats: DocumentStats): void
}>()

const EDITOR_COLORS = accents.filter(
  (accent) => accent.id !== "base" && accent.id !== "custom"
)

const TEXT_COLORS: ColorOption[] = EDITOR_COLORS.map((accent) => ({
  id: accent.id,
  name: accent.name,
  value: `var(--color-${accent.id}-500)`,
}))

const HIGHLIGHT_COLORS: ColorOption[] = EDITOR_COLORS.map((accent) => ({
  id: accent.id,
  name: accent.name,
  value: `var(--color-${accent.id}-300)`,
}))

const FONT_SIZES = ["12px", "14px", "16px", "18px", "24px", "32px"]

// Values are the app's own font tokens, so families follow the brand.
const FONT_FAMILIES = [
  {
    id: "sans",
    labelKey: "components.textEditor.fontSans",
    value: "var(--font-sans)",
  },
  {
    id: "serif",
    labelKey: "components.textEditor.fontSerif",
    value: "var(--font-serif)",
  },
  {
    id: "mono",
    labelKey: "components.textEditor.fontMono",
    value: "var(--font-mono)",
  },
]

const LINE_HEIGHTS = ["1", "1.25", "1.5", "2"]

/** Shared by text (TextAlign) and embeds (the embed's `align`). */
const ALIGNMENTS = [
  {
    value: "left",
    icon: IconAlignLeft,
    labelKey: "components.textEditor.alignLeftButton",
  },
  {
    value: "center",
    icon: IconAlignCenter,
    labelKey: "components.textEditor.alignCenterButton",
  },
  {
    value: "right",
    icon: IconAlignRight,
    labelKey: "components.textEditor.alignRightButton",
  },
] as const

/**
 * Block types for the bubble menu's selector. Labels reuse the slash-menu
 * titles. Containers come after Text so `findLast` over `isActive` reports
 * "Bullet list" (not "Text") for a paragraph inside a list or quote.
 */
const BLOCK_TYPES: {
  id: string
  icon: Component
  labelKey: string
  isActive: (e: TiptapEditor) => boolean
  apply: (e: TiptapEditor) => void
}[] = [
  {
    id: "text",
    icon: IconText,
    labelKey: "components.textEditor.slash.textTitle",
    isActive: (e) => e.isActive("paragraph"),
    apply: (e) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .setParagraph()
        .run(),
  },
  ...([1, 2, 3] as const).map((level) => ({
    id: `heading-${level}`,
    icon: [IconHeading1, IconHeading2, IconHeading3][level - 1]!,
    labelKey: `components.textEditor.slash.heading${level}Title`,
    isActive: (e: TiptapEditor) => e.isActive("heading", { level }),
    apply: (e: TiptapEditor) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .toggleHeading({ level })
        .run(),
  })),
  {
    id: "bullet-list",
    icon: IconList,
    labelKey: "components.textEditor.slash.bulletListTitle",
    isActive: (e) => e.isActive("bulletList"),
    apply: (e) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .toggleBulletList()
        .run(),
  },
  {
    id: "ordered-list",
    icon: IconListOrdered,
    labelKey: "components.textEditor.slash.orderedListTitle",
    isActive: (e) => e.isActive("orderedList"),
    apply: (e) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .toggleOrderedList()
        .run(),
  },
  {
    id: "task-list",
    icon: IconListChecks,
    labelKey: "components.textEditor.slash.taskListTitle",
    isActive: (e) => e.isActive("taskList"),
    apply: (e) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .toggleTaskList()
        .run(),
  },
  {
    id: "blockquote",
    icon: IconQuote,
    labelKey: "components.textEditor.slash.blockquoteTitle",
    isActive: (e) => e.isActive("blockquote"),
    apply: (e) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .toggleBlockquote()
        .run(),
  },
  {
    id: "code-block",
    icon: IconCode,
    labelKey: "components.textEditor.slash.codeBlockTitle",
    isActive: (e) => e.isActive("codeBlock"),
    apply: (e) =>
      e
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .toggleCodeBlock()
        .run(),
  },
]

/**
 * Block toggles act on the text inside a block. A whole-block selection (the
 * grip handle's) becomes one over that block's text first: given the node
 * itself, a list toggle wraps only the first item and lifts out the rest.
 */
const applyBlockType = (
  currentEditor: TiptapEditor,
  block: (typeof BLOCK_TYPES)[number]
) => {
  const { selection, doc, tr } = currentEditor.state
  if (
    selection instanceof NodeSelection &&
    selection.node.isBlock &&
    !selection.node.isAtom
  ) {
    const start = PmSelection.findFrom(doc.resolve(selection.from), 1, true)
    const end = PmSelection.findFrom(doc.resolve(selection.to), -1, true)
    if (start && end && start.from <= end.to) {
      currentEditor.view.dispatch(
        tr.setSelection(TextSelection.create(doc, start.from, end.to))
      )
    }
  }
  block.apply(currentEditor)
}

const MARK_TOGGLES = [
  { name: "bold", icon: IconBold, labelKey: "components.textEditor.bold" },
  {
    name: "italic",
    icon: IconItalic,
    labelKey: "components.textEditor.italic",
  },
  {
    name: "underline",
    icon: IconUnderline,
    labelKey: "components.textEditor.underline",
  },
  {
    name: "strike",
    icon: IconStrikethrough,
    labelKey: "components.textEditor.strike",
  },
  { name: "code", icon: IconBraces, labelKey: "components.textEditor.code" },
]

// Plain-text paste that starts like markdown (heading, list, quote, fence,
// task box) or carries inline markdown (bold, code, link) is converted.
// ponytail: heuristic, misfires only on plain text that genuinely looks like md.
const MARKDOWN_HINT =
  /^(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|- \[[ xX]\]\s)|\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)/m

const PLACEHOLDER_CONTAINER_KEYS: Record<string, string> = {
  bulletList: "bulletListTitle",
  orderedList: "orderedListTitle",
  taskList: "taskListTitle",
  blockquote: "blockquoteTitle",
}

const READING_WORDS_PER_MINUTE = 200
const MODEL_EMIT_DEBOUNCE_MS = 120

const createEmptyDoc = (): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph" }],
})

const isJSONDoc = (value: unknown): value is JSONContent =>
  typeof value === "object" &&
  value !== null &&
  (value as { type?: unknown }).type === "doc"

const parseModelValue = (raw: string | undefined): JSONContent => {
  const trimmed = raw?.trim() ?? ""
  if (!trimmed.length) {
    return createEmptyDoc()
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (isJSONDoc(parsed)) {
      return parsed
    }
  } catch {
    // Fallback to paragraph text.
  }

  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: raw ?? "",
          },
        ],
      },
    ],
  }
}

const isEmptyDoc = (value: JSONContent | null | undefined): boolean => {
  if (!value || value.type !== "doc") {
    return false
  }

  const nodes = value.content ?? []
  if (!nodes.length) {
    return true
  }

  if (nodes.length > 1) {
    return false
  }

  const [node] = nodes
  if (!node || node.type !== "paragraph") {
    return false
  }

  return !node.content?.length
}

const serializeModelValue = (value: JSONContent | null | undefined): string => {
  if (!value || isEmptyDoc(value)) {
    return ""
  }

  return JSON.stringify(value)
}

const normalizeIncomingModelValue = (value: string | undefined): string => {
  const normalized = value ?? ""
  return normalized.trim().length ? normalized : ""
}

const normalizeLinkHref = (href: string): string | null => {
  const trimmed = href.trim()
  if (!trimmed.length) {
    return ""
  }

  if (/^(mailto:|tel:)/i.test(trimmed)) {
    return trimmed
  }

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  try {
    return new URL(withProtocol).toString()
  } catch {
    return null
  }
}

const isReadOnly = computed(() => props.readOnly)
const initialContent = parseModelValue(props.modelValue)
let currentSerializedModelValue = serializeModelValue(initialContent)

let modelEmitTimer: ReturnType<typeof setTimeout> | null = null
let pendingModelValue: string | null = null

const isLinkDialogOpen = ref(false)
const linkDialogHref = ref<string | null>(null)
const isEmbedDialogOpen = ref(false)
const slashPanelState = ref<SlashCommandPanelState | null>(null)
const dragHandleNodePos = ref<number | null>(null)
const dragHandleBlockId = ref<string | null>(null)
const isMathDialogOpen = ref(false)
/** `pos === null` inserts a new node; a number edits the node there. */
const mathTarget = ref<{
  kind: "inline" | "block"
  pos: number | null
  latex: string
}>({ kind: "inline", pos: null, latex: "" })
const tableOfContentsItems = shallowRef<TableOfContentData>([])
let tableOfContentsScrollParent: HTMLElement | Window = window

const emojiPanelState = ref<EmojiPanelState | null>(null)
const mentionPanelState = ref<MentionPanelState | null>(null)
/** Find bar seed term; `null` while the bar is closed. */
const findTerm = ref<string | null>(null)
/** Bumped per ⌘F so a second press re-seeds and refocuses an open bar. */
const findBarKey = ref(0)

const openFindBar = () => {
  const currentEditor = editor.value
  if (!currentEditor) return
  const { from, to } = currentEditor.state.selection
  // Seed with a short single-line selection, like every other find bar.
  const selected = currentEditor.state.doc.textBetween(from, to, " ")
  findTerm.value = selected.length <= 80 ? selected : ""
  findBarKey.value++
}

// People and agents of the current team, read live so a newly added member
// is mentionable without reopening the doc.
const { teamMembers } = storeToRefs(useMembershipStore())
const mentionCandidates = (): MentionCandidate[] =>
  teamMembers.value.flatMap((member): MentionCandidate[] => {
    if (isAgentMembership(member)) {
      return [
        {
          id: member.agentId,
          label: member.agent.name,
          detail: member.agent.description,
          group: t("components.textEditor.mentionAgentsGroup"),
          icon: IconBot,
        },
      ]
    }
    const label = member.user?.displayName || member.user?.email
    return label
      ? [
          {
            id: member.userId,
            label,
            detail: member.user?.displayName
              ? (member.user.email ?? undefined)
              : undefined,
            group: t("components.textEditor.mentionPeopleGroup"),
            icon: IconUserRound,
          },
        ]
      : []
  })
/**
 * True while a pointer selection is being dragged: the bubble menu stays
 * hidden until the mouse comes up instead of popping in at every pause.
 */
const isPointerSelecting = ref(false)
useEventListener(window, "pointerup", () => (isPointerSelecting.value = false))
const slashPanelId = useId()
const emojiPanelId = useId()
const mentionPanelId = useId()

const tiptapCollab =
  props.collaborationDoc && props.collaborationAwareness
    ? useTiptapCollab(props.collaborationDoc, props.collaborationAwareness)
    : null

const openLinkDialog = () => {
  const currentEditor = editor.value
  if (!currentEditor) {
    return
  }

  const href = currentEditor.getAttributes("link").href
  linkDialogHref.value = typeof href === "string" ? href : ""
  isLinkDialogOpen.value = true
}

const applyLinkFromDialog = (value: string) => {
  const currentEditor = editor.value
  if (!currentEditor) {
    return
  }

  const normalized = normalizeLinkHref(value)
  if (normalized === null) {
    showErrorToast(
      t("components.textEditor.invalidUrl"),
      t("components.textEditor.invalidUrlDescription")
    )
    return
  }

  const chain = currentEditor.chain().focus().extendMarkRange("link")
  if (!normalized.length) {
    chain.unsetLink().run()
    return
  }

  chain.setLink({ href: normalized }).run()
}

const removeLinkFromDialog = () => {
  editor.value?.chain().focus().extendMarkRange("link").unsetLink().run()
}

/** What the embed dialog works on when editing: the node's position,
 *  address and alt text; null inserts a new embed. */
const embedTarget = ref<{
  pos: number
  src: string
  alt: string | null
} | null>(null)

const openEmbedDialog = () => {
  embedTarget.value = null
  isEmbedDialogOpen.value = true
}

/** Edit the selected embed in the same dialog. */
const editEmbed = () => {
  const selection = editor.value?.state.selection
  if (
    !(selection instanceof NodeSelection) ||
    selection.node.type.name !== "embed"
  )
    return
  embedTarget.value = {
    pos: selection.from,
    src: String(selection.node.attrs.src ?? ""),
    alt: (selection.node.attrs.alt as string | null) ?? null,
  }
  isEmbedDialogOpen.value = true
}

/** Insert a new embed, or change the edited one's address and alt text:
 *  it keeps its alignment and width, and takes the new file's name and type
 *  (a typed URL drops the old ones). */
const submitEmbedFromDialog = ({
  src,
  alt,
  file,
}: {
  src: string
  alt: string | null
  file?: { name: string; type: string }
}) => {
  const target = embedTarget.value
  const attrs = {
    src,
    alt,
    name: file?.name ?? null,
    type: file?.type || null,
  }
  const chain = editor.value?.chain().focus()
  if (!chain) return
  if (target) {
    chain
      .command(({ tr }) => {
        const node = tr.doc.nodeAt(target.pos)
        if (node?.type.name !== "embed") return false
        // Same link, no new file: only the alt text changed.
        const sameFile = !file && src === safeEmbedSrc(node.attrs.src)
        tr.setNodeMarkup(target.pos, undefined, {
          ...node.attrs,
          ...(sameFile ? { alt } : attrs),
        })
        return true
      })
      .setNodeSelection(target.pos)
      .run()
    return
  }
  chain.insertContent({ type: "embed", attrs }).run()
}

const openMathDialog = (
  kind: "inline" | "block",
  pos: number | null = null,
  latex = ""
) => {
  mathTarget.value = { kind, pos, latex }
  isMathDialogOpen.value = true
}

const applyMathFromDialog = (latex: string) => {
  const currentEditor = editor.value
  if (!currentEditor) return
  const { kind, pos } = mathTarget.value
  const chain = currentEditor.chain().focus()

  if (pos === null) {
    if (!latex) return
    if (kind === "inline") chain.insertInlineMath({ latex }).run()
    else chain.insertBlockMath({ latex }).run()
    return
  }

  if (!latex) {
    removeMathFromDialog()
    return
  }
  if (kind === "inline") chain.updateInlineMath({ latex, pos }).run()
  else chain.updateBlockMath({ latex, pos }).run()
}

const removeMathFromDialog = () => {
  const { kind, pos } = mathTarget.value
  if (pos === null) return
  const chain = editor.value?.chain().focus()
  if (kind === "inline") chain?.deleteInlineMath({ pos }).run()
  else chain?.deleteBlockMath({ pos }).run()
}

const createSlashCommands = (): SlashCommandItem[] => [
  {
    id: "text",
    title: t("components.textEditor.slash.textTitle"),
    description: t("components.textEditor.slash.textDescription"),
    group: t("components.textEditor.slash.basicGroup"),
    icon: IconText,
    keywords: ["paragraph", "plain", "p"],
    run: (activeEditor) => {
      activeEditor.chain().focus().setParagraph().run()
    },
  },
  {
    id: "heading-1",
    title: t("components.textEditor.slash.heading1Title"),
    description: t("components.textEditor.slash.heading1Description"),
    group: t("components.textEditor.slash.basicGroup"),
    icon: IconHeading1,
    shortcut: "#",
    keywords: ["h1", "title"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleHeading({ level: 1 }).run()
    },
  },
  {
    id: "heading-2",
    title: t("components.textEditor.slash.heading2Title"),
    description: t("components.textEditor.slash.heading2Description"),
    group: t("components.textEditor.slash.basicGroup"),
    icon: IconHeading2,
    shortcut: "##",
    keywords: ["h2", "subtitle"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleHeading({ level: 2 }).run()
    },
  },
  {
    id: "heading-3",
    title: t("components.textEditor.slash.heading3Title"),
    description: t("components.textEditor.slash.heading3Description"),
    group: t("components.textEditor.slash.basicGroup"),
    icon: IconHeading3,
    shortcut: "###",
    keywords: ["h3"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleHeading({ level: 3 }).run()
    },
  },
  {
    id: "bullet-list",
    title: t("components.textEditor.slash.bulletListTitle"),
    description: t("components.textEditor.slash.bulletListDescription"),
    group: t("components.textEditor.slash.listsGroup"),
    icon: IconList,
    shortcut: "-",
    keywords: ["list", "ul"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleBulletList().run()
    },
  },
  {
    id: "ordered-list",
    title: t("components.textEditor.slash.orderedListTitle"),
    description: t("components.textEditor.slash.orderedListDescription"),
    group: t("components.textEditor.slash.listsGroup"),
    icon: IconListOrdered,
    shortcut: "1.",
    keywords: ["list", "ol", "numbered"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleOrderedList().run()
    },
  },
  {
    id: "task-list",
    title: t("components.textEditor.slash.taskListTitle"),
    description: t("components.textEditor.slash.taskListDescription"),
    group: t("components.textEditor.slash.listsGroup"),
    icon: IconListChecks,
    shortcut: "[ ]",
    keywords: ["todo", "checklist", "task"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleTaskList().run()
    },
  },
  {
    id: "blockquote",
    title: t("components.textEditor.slash.blockquoteTitle"),
    description: t("components.textEditor.slash.blockquoteDescription"),
    group: t("components.textEditor.slash.blocksGroup"),
    icon: IconQuote,
    shortcut: ">",
    keywords: ["quote"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleBlockquote().run()
    },
  },
  {
    id: "code-block",
    title: t("components.textEditor.slash.codeBlockTitle"),
    description: t("components.textEditor.slash.codeBlockDescription"),
    group: t("components.textEditor.slash.blocksGroup"),
    icon: IconCode,
    shortcut: "```",
    keywords: ["code", "snippet"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleCodeBlock().run()
    },
  },
  {
    id: "details",
    title: t("components.textEditor.slash.detailsTitle"),
    description: t("components.textEditor.slash.detailsDescription"),
    group: t("components.textEditor.slash.blocksGroup"),
    icon: IconListCollapse,
    keywords: ["toggle", "collapse", "details", "accordion"],
    run: (activeEditor) => {
      activeEditor.chain().focus().setDetails().run()
    },
  },
  {
    id: "callout",
    title: t("components.textEditor.slash.calloutTitle"),
    description: t("components.textEditor.slash.calloutDescription"),
    group: t("components.textEditor.slash.blocksGroup"),
    icon: IconInfo,
    keywords: ["callout", "note", "aside", "info", "tip"],
    run: (activeEditor) => {
      activeEditor.chain().focus().wrapIn("callout").run()
    },
  },
  {
    id: "math-block",
    title: t("components.textEditor.slash.mathBlockTitle"),
    description: t("components.textEditor.slash.mathBlockDescription"),
    group: t("components.textEditor.slash.blocksGroup"),
    icon: IconSquareSigma,
    shortcut: "$$$x$$$",
    keywords: ["math", "latex", "equation", "formula"],
    run: () => {
      openMathDialog("block")
    },
  },
  {
    id: "divider",
    title: t("components.textEditor.slash.dividerTitle"),
    description: t("components.textEditor.slash.dividerDescription"),
    group: t("components.textEditor.slash.insertGroup"),
    icon: IconMinus,
    shortcut: "---",
    keywords: ["hr", "rule", "separator", "line"],
    run: (activeEditor) => {
      activeEditor.chain().focus().setHorizontalRule().run()
    },
  },
  {
    id: "math-inline",
    title: t("components.textEditor.slash.mathInlineTitle"),
    description: t("components.textEditor.slash.mathInlineDescription"),
    group: t("components.textEditor.slash.insertGroup"),
    icon: IconSigma,
    shortcut: "$$x$$",
    keywords: ["math", "latex", "equation", "inline"],
    run: () => {
      openMathDialog("inline")
    },
  },
  {
    id: "insert-embed",
    title: t("components.textEditor.slash.embedTitle"),
    description: t("components.textEditor.slash.embedDescription"),
    group: t("components.textEditor.slash.insertGroup"),
    icon: IconFile,
    keywords: [
      "embed",
      "image",
      "photo",
      "youtube",
      "video",
      "pdf",
      "audio",
      "file",
      "upload",
      "attachment",
      "media",
    ],
    run: openEmbedDialog,
  },
  {
    id: "insert-table",
    title: t("components.textEditor.slash.tableTitle"),
    description: t("components.textEditor.slash.tableDescription"),
    group: t("components.textEditor.slash.insertGroup"),
    icon: IconTable,
    keywords: ["table", "grid"],
    run: (activeEditor) => {
      activeEditor
        .chain()
        .focus()
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run()
    },
  },
  {
    id: "align-left",
    title: t("components.textEditor.slash.alignLeftTitle"),
    description: t("components.textEditor.slash.alignLeftDescription"),
    group: t("components.textEditor.slash.formattingGroup"),
    icon: IconAlignLeft,
    keywords: ["align", "left"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleTextAlign("left").run()
    },
  },
  {
    id: "align-center",
    title: t("components.textEditor.slash.alignCenterTitle"),
    description: t("components.textEditor.slash.alignCenterDescription"),
    group: t("components.textEditor.slash.formattingGroup"),
    icon: IconAlignCenter,
    keywords: ["align", "center"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleTextAlign("center").run()
    },
  },
  {
    id: "align-right",
    title: t("components.textEditor.slash.alignRightTitle"),
    description: t("components.textEditor.slash.alignRightDescription"),
    group: t("components.textEditor.slash.formattingGroup"),
    icon: IconAlignRight,
    keywords: ["align", "right"],
    run: (activeEditor) => {
      activeEditor.chain().focus().toggleTextAlign("right").run()
    },
  },
]

const aiMenu = useTemplateRef("aiMenu")
const openAIMenu = () => aiMenu.value?.open()

/** "Continue writing" needs something above the caret to continue from. */
const hasTextBeforeCaret = computed(() => {
  const state = editor.value?.state
  if (!state) return false
  return !!state.doc.textBetween(0, state.selection.from, "\n").trim()
})

/**
 * The panel the editor scrolls in. Tiptap's menus reposition on their
 * `scrollTarget`'s scroll, which defaults to the window; this editor scrolls
 * inside its own panel, so they'd otherwise stay where they first opened.
 */
const editorScrollParent = (): HTMLElement | Window => {
  let node = editor.value?.view.dom.parentElement
  for (; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node
  }
  return window
}

/**
 * Selection menu: above the selection, following the panel's scroll. A
 * selection taller than the panel (a whole long list) keeps the menu pinned
 * inside the visible area rather than off screen at either end.
 */
const bubbleMenuOptions = {
  placement: "top-start" as const,
  offset: 10,
  shift: { crossAxis: true, padding: 8 },
  // A getter: read once when Tiptap registers the menu, after the editor
  // is in the page.
  get scrollTarget() {
    return editorScrollParent()
  },
}

// Tiptap anchors the floating menu at the caret, where the empty line's "/"
// hint sits; offset it along the line so it ends at the block's right edge.
const floatingMenuOptions = {
  placement: "right" as const,
  flip: false,
  get scrollTarget() {
    return editorScrollParent()
  },
  offset: ({ rects }: { rects: { floating: { width: number } } }) => {
    const view = editor.value?.view
    if (!view) return 8
    const { from, $anchor } = view.state.selection
    // A top-level anchor (a selected image, rule or embed) has no block.
    if (!$anchor.depth) return 8
    const block = view.nodeDOM($anchor.before()) as HTMLElement | null
    if (!block) return 8
    const caret = posToDOMRect(view, from, from)
    const room =
      block.getBoundingClientRect().right - caret.right - rects.floating.width
    return Math.max(8, room)
  },
}

const aiSlashCommands = (): SlashCommandItem[] =>
  props.streamAi
    ? [
        {
          id: "ask-ai",
          title: t("components.textEditor.ai.askTitle"),
          description: t("components.textEditor.ai.askDescription"),
          group: t("components.textEditor.ai.group"),
          icon: IconSparkles,
          keywords: ["ai", "write", "generate", "assistant"],
          run: openAIMenu,
        },
      ]
    : []

const slashCommandExtension = createSlashCommandExtension({
  items: [...aiSlashCommands(), ...createSlashCommands()],
  onChange: (state) => {
    slashPanelState.value = state
  },
})

const extensions = [
  StarterKit.configure({
    codeBlock: false,
    heading: {
      levels: [1, 2, 3],
    },
    link: {
      openOnClick: false,
      autolink: true,
      defaultProtocol: "https",
    },
    undoRedo: props.collaborationDoc ? false : {},
  }),
  Highlight.configure({ multicolor: true }),
  TextStyle,
  Color,
  BackgroundColor,
  FontFamily,
  FontSize,
  LineHeight,
  Typography,
  // Names the empty block holding the caret ("Heading 2", "To-do list"),
  // reusing the slash-menu titles; plain text keeps the "/" hint.
  Placeholder.configure({
    includeChildren: true,
    placeholder: ({ editor: currentEditor, node, pos }) => {
      if (node.type.name === "heading") {
        return t(`components.textEditor.slash.heading${node.attrs.level}Title`)
      }
      // `pos` sits before the paragraph: its parent is a quote or list item,
      // the item's parent the list. Decorations are built for the incoming
      // doc while `editor.state` may still hold the old one (setContent), so
      // only trust `pos` when it still points at this node.
      const doc = currentEditor.state.doc
      const $pos =
        pos <= doc.content.size && doc.nodeAt(pos) === node
          ? doc.resolve(pos)
          : null
      const containers = $pos
        ? [$pos.parent, $pos.node(Math.max($pos.depth - 1, 0))]
        : []
      const containerKey = containers
        .map((container) => PLACEHOLDER_CONTAINER_KEYS[container.type.name])
        .find(Boolean)
      return t(
        containerKey
          ? `components.textEditor.slash.${containerKey}`
          : "components.textEditor.typeForCommands"
      )
    },
  }),
  TableOfContents.configure({
    getIndex: getHierarchicalIndexes,
    onUpdate: (items) => {
      tableOfContentsItems.value = items
    },
    scrollParent: () => tableOfContentsScrollParent,
  }),
  CharacterCount,
  Selection,
  TaskList,
  TaskItem.configure({
    nested: true,
  }),
  CodeBlockShiki,
  Table.configure({
    resizable: true,
    allowTableNodeSelection: true,
  }),
  TableRow,
  TableHeader,
  TableCell,
  CellSelectionEdges,
  Subscript,
  Superscript,
  TextAlign.configure({
    types: ["heading", "paragraph"],
  }),
  // Stable block ids for future anchors/deep links. Skips Yjs-remote
  // transactions per the official collab integration. Known ceiling: an agent
  // rewrite drops the ids (the markdown converter strips attrs), so ids are
  // stable only between agent edits. Headings are left to TableOfContents:
  // both extensions own an `id` attr, and TOC re-stamps it on first text.
  UniqueID.configure({
    types: ["paragraph"],
    filterTransaction: (transaction) => !isChangeOrigin(transaction),
  }),
  // The shared node (also the markdown converter's) plus the editor's view:
  // its mark is the tone menu.
  Callout.extend({
    addNodeView: () =>
      VueNodeViewRenderer(
        TextEditorCallout as Parameters<typeof VueNodeViewRenderer>[0]
      ),
  }),
  Embed.extend({
    addNodeView: () =>
      VueNodeViewRenderer(
        TextEditorEmbed as Parameters<typeof VueNodeViewRenderer>[0]
      ),
    addProseMirrorPlugins: () => [embedRowsPlugin()],
  }),
  Details.configure({
    persist: true,
  }),
  DetailsSummary,
  DetailsContent,
  Mathematics.configure({
    inlineOptions: {
      onClick: (node, pos) => openMathDialog("inline", pos, node.attrs.latex),
    },
    blockOptions: {
      onClick: (node, pos) => openMathDialog("block", pos, node.attrs.latex),
    },
  }),
  Emoji.configure({
    emojis,
    enableEmoticons: true,
    suggestion: createEmojiSuggestion({
      emojis,
      onChange: (state) => {
        emojiPanelState.value = state
      },
    }),
  }),
  Mention.configure({
    HTMLAttributes: { class: "mention" },
    suggestion: createMentionSuggestion({
      getCandidates: mentionCandidates,
      onChange: (state) => {
        mentionPanelState.value = state
      },
    }),
  }),
  FindAndReplace.extend({
    addKeyboardShortcuts() {
      return {
        "Mod-f": () => {
          openFindBar()
          return true
        },
      }
    },
  }).configure({ searchDebounceMs: 80, injectCSS: false }),
  slashCommandExtension,
  Markdown,
]

if (tiptapCollab) {
  extensions.push(...(tiptapCollab.extensions as (typeof extensions)[number][]))
}

/**
 * Upload every dropped/pasted file, then insert them as one content array
 * (single undo step, preserved order). `pos === null` inserts at the caret
 * (paste); a number inserts at the drop position.
 */
const insertUploadedFiles = async (
  currentEditor: TiptapEditor,
  files: File[],
  pos: number | null
) => {
  const upload = props.uploadFile
  if (!upload) return

  const nodes: JSONContent[] = []
  for (const file of files) {
    try {
      const src = await upload(file)
      // Attachment uploads refuse HTML, SVG and scripts.
      nodes.push({
        type: "embed",
        attrs: { src, name: file.name, type: file.type || null },
      })
    } catch (error) {
      showErrorToast(
        t("components.textEditor.uploadFailed"),
        (error as Error).message
      )
    }
  }

  if (!nodes.length || currentEditor.isDestroyed) return
  const chain = currentEditor.chain().focus()
  if (pos === null) {
    chain.insertContent(nodes).run()
  } else {
    chain.insertContentAt(pos, nodes).run()
  }
}

if (props.uploadFile) {
  extensions.push(
    FileHandler.configure({
      onDrop: (currentEditor, files, pos) => {
        void insertUploadedFiles(currentEditor, files, pos)
      },
      onPaste: (currentEditor, files) => {
        void insertUploadedFiles(currentEditor, files, null)
      },
    })
  )
}

const clearPendingModelEmit = () => {
  if (modelEmitTimer !== null) {
    clearTimeout(modelEmitTimer)
    modelEmitTimer = null
  }

  pendingModelValue = null
}

const flushPendingModelEmit = () => {
  if (pendingModelValue === null) {
    return
  }

  const nextValue = pendingModelValue
  pendingModelValue = null
  emit("update:modelValue", nextValue)
}

const scheduleModelEmit = (value: string, immediate = false) => {
  pendingModelValue = value

  if (immediate) {
    if (modelEmitTimer !== null) {
      clearTimeout(modelEmitTimer)
      modelEmitTimer = null
    }
    flushPendingModelEmit()
    return
  }

  if (modelEmitTimer !== null) {
    return
  }

  modelEmitTimer = setTimeout(() => {
    modelEmitTimer = null
    flushPendingModelEmit()
  }, MODEL_EMIT_DEBOUNCE_MS)
}

const updateEditorStats = (currentEditor: TiptapEditor) => {
  const characterCountStorage = currentEditor.storage.characterCount as
    | {
        characters: () => number
        words: () => number
      }
    | undefined

  const characters = characterCountStorage?.characters?.() ?? 0
  const words = characterCountStorage?.words?.() ?? 0

  emit("stats", {
    characters,
    words,
    readingMinutes: Math.ceil(words / READING_WORDS_PER_MINUTE),
  })
}

/** Nearest ancestor that actually scrolls vertically (native ScrollContainer). */
const findScrollParent = (el: HTMLElement): HTMLElement | Window => {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node
  }
  return window
}

const syncTableOfContentsScrollParent = (currentEditor: TiptapEditor) => {
  const storage = currentEditor.storage.tableOfContents as
    TableOfContentsStorage | undefined

  if (!storage) {
    return
  }

  const nextScrollParent = findScrollParent(currentEditor.view.dom)

  if (nextScrollParent === tableOfContentsScrollParent) {
    return
  }

  tableOfContentsScrollParent.removeEventListener(
    "scroll",
    storage.scrollHandler
  )
  tableOfContentsScrollParent = nextScrollParent
  tableOfContentsScrollParent.addEventListener("scroll", storage.scrollHandler)
}

const syncModelFromEditor = (
  currentEditor: TiptapEditor,
  options?: { immediate?: boolean }
) => {
  const serialized = serializeModelValue(currentEditor.getJSON())

  currentSerializedModelValue = serialized
  updateEditorStats(currentEditor)
  scheduleModelEmit(serialized, options?.immediate ?? false)
}

// `onUpdate` fires on every keystroke; serializing the whole ProseMirror doc
// (a full JSON.stringify) + recomputing stats there is O(doc) per keypress.
// Debounce that work: schedule once, then serialize + emit a single time when
// the window closes. Reuses `modelEmitTimer` so `clearPendingModelEmit` (the
// external-write path) and a final `flush()` both cancel/drain it correctly.
const scheduleModelSync = () => {
  if (modelEmitTimer !== null) return
  modelEmitTimer = setTimeout(() => {
    modelEmitTimer = null
    const currentEditor = editor.value
    if (currentEditor) syncModelFromEditor(currentEditor, { immediate: true })
  }, MODEL_EMIT_DEBOUNCE_MS)
}

const editor = useEditor({
  editable: !props.readOnly,
  content: props.collaborationDoc ? undefined : initialContent,
  editorProps: {
    attributes: {
      class:
        "tiptap prose prose-sm max-w-none dark:prose-invert px-6 py-10 sm:p-16 focus:outline-none",
    },
    // Rich (HTML) pastes keep ProseMirror's default handling; plain text that
    // looks like markdown is parsed by the official Markdown extension, using
    // this editor's own extensions (same format agents read and write).
    handleDOMEvents: {
      pointerdown: (_view, event) => {
        if (event.button === 0) isPointerSelecting.value = true
        return false
      },
    },
    handlePaste: (_view, event) => {
      const currentEditor = editor.value
      const data = event.clipboardData
      if (!currentEditor || !data || data.types.includes("text/html")) {
        return false
      }
      if (currentEditor.isActive("codeBlock")) return false

      const text = data.getData("text/plain")
      if (!MARKDOWN_HINT.test(text)) return false

      return currentEditor.commands.insertContent(text, {
        contentType: "markdown",
      })
    },
  },
  extensions,
  onCreate: ({ editor: currentEditor }) => {
    migrateMathStrings(currentEditor)
    healEmojiShortcodes(currentEditor)

    if (
      props.collaborationDoc &&
      props.seedEmptyDoc &&
      currentEditor.isEmpty &&
      (props.modelValue ?? "").trim().length
    ) {
      try {
        const content = props.modelValue ?? ""
        seedDocument(props.collaborationDoc, content, (seed) =>
          prosemirrorJSONToYXmlFragment(
            currentEditor.schema,
            parseModelValue(content),
            seed.getXmlFragment(TIPTAP_COLLAB_FIELD)
          )
        )
      } catch (error) {
        console.error(
          "[TextEditor] Failed to hydrate collaborative content:",
          error
        )
      }
      migrateMathStrings(currentEditor)
      healEmojiShortcodes(currentEditor)
    }

    syncTableOfContentsScrollParent(currentEditor)
    syncModelFromEditor(currentEditor, { immediate: true })

    if (!scrollToHashBlock(currentEditor)) {
      const retryHashScroll = () => {
        if (scrollToHashBlock(currentEditor)) {
          currentEditor.off("update", retryHashScroll)
        }
      }
      currentEditor.on("update", retryHashScroll)
    }
    // Report the canonical serialization of the loaded doc as the sync
    // baseline. `syncModelFromEditor` has just set `currentSerializedModelValue`
    // to exactly this value and emitted it via `update:modelValue`, so the
    // parent's `editorContent` already matches — adopting it as the baseline
    // makes `isDirty` false on open even when the stored `content` was a
    // non-canonical (e.g. agent-authored) encoding of the same document.
    emit("baseline", currentSerializedModelValue)

    // Hand the page this editor's agent-edit seam. The Y.XmlFragment write that
    // used to live in a watcher here now lives in the Tiptap adapter; the page
    // applies relayed edits through it. Only meaningful while collaborating.
    if (props.collaborationDoc) {
      emit(
        "adapter",
        createTiptapEditorAdapter({
          ydoc: props.collaborationDoc,
          isApplier: () => props.applierStatus?.() ?? false,
          schema: currentEditor.schema,
          parseContent: parseModelValue,
          afterApply: () => {
            migrateMathStrings(currentEditor)
            healEmojiShortcodes(currentEditor)
          },
        })
      )
    }
  },
  onUpdate: () => {
    scheduleModelSync()
  },
})

onMounted(async () => {
  // EditorContent moves the editor DOM into place on its own nextTick, so the
  // scroll container is only findable one tick after this component mounts.
  await nextTick()
  const currentEditor = editor.value
  if (!currentEditor || currentEditor.isDestroyed) {
    return
  }

  syncTableOfContentsScrollParent(currentEditor)
  currentEditor.commands.updateTableOfContents()
})

watch(
  () => props.modelValue,
  (value) => {
    const currentEditor = editor.value
    if (!currentEditor) {
      return
    }

    // When collaboration is active, Yjs owns the document state — skip
    // external modelValue writes to avoid clobbering collaborative edits
    if (props.collaborationDoc) {
      return
    }

    const normalizedIncoming = normalizeIncomingModelValue(value)
    if (normalizedIncoming === currentSerializedModelValue) {
      return
    }

    const nextJson = parseModelValue(value)
    const nextSerialized = serializeModelValue(nextJson)
    if (nextSerialized === currentSerializedModelValue) {
      return
    }

    clearPendingModelEmit()
    try {
      currentEditor.commands.setContent(nextJson, {
        emitUpdate: false,
      })
    } catch (error) {
      console.error("[TextEditor] Failed to sync model value:", error)
      currentEditor.commands.setContent(createEmptyDoc(), {
        emitUpdate: false,
      })
    }

    currentSerializedModelValue = serializeModelValue(currentEditor.getJSON())
    updateEditorStats(currentEditor)
  }
)

watch(
  () => props.readOnly,
  (next) => {
    editor.value?.setEditable(!next, false)
  }
)

/**
 * Force the model to reflect the live document now, cancelling any pending
 * debounced emit. Called before a save so keystrokes typed within the debounce
 * window aren't dropped from the persisted content.
 */
const flush = () => {
  const currentEditor = editor.value
  if (!currentEditor) return
  syncModelFromEditor(currentEditor, { immediate: true })
}

defineExpose({ flush })

onBeforeUnmount(() => {
  if (modelEmitTimer !== null) {
    clearTimeout(modelEmitTimer)
    modelEmitTimer = null
  }

  // Drop this editor's adapter before its Y.Doc/editor go away, so the page
  // can't apply a relayed edit through a torn-down editor.
  emit("adapter", null)

  // Serialize + emit the LIVE doc (not just any already-serialized pending
  // value) — with the debounced sync above, edits since the last window may
  // not be serialized yet, so `flushPendingModelEmit` alone would drop them.
  flush()
  editor.value?.destroy()
})

// Screen readers: focus stays in the editor, so point it at the highlighted
// option of whichever suggestion panel is open.
watchEffect(() => {
  const dom = editor.value?.view.dom
  if (!dom) return
  const [panelId, state] = slashPanelState.value
    ? [slashPanelId, slashPanelState.value]
    : mentionPanelState.value
      ? [mentionPanelId, mentionPanelState.value]
      : [emojiPanelId, emojiPanelState.value]
  if (state?.items.length) {
    dom.setAttribute("aria-controls", panelId)
    dom.setAttribute(
      "aria-activedescendant",
      `${panelId}-${state.selectedIndex}`
    )
  } else {
    dom.removeAttribute("aria-controls")
    dom.removeAttribute("aria-activedescendant")
  }
})

const activeBlock = computed(() => {
  const currentEditor = editor.value
  return (
    (currentEditor &&
      BLOCK_TYPES.findLast((block) => block.isActive(currentEditor))) ??
    BLOCK_TYPES[0]!
  )
})

/**
 * Whether one of the bubble menu's own popups (block type, color, table,
 * width) is open. Their content renders outside the bubble menu, so focus
 * moving into one reads as the editor blurring; without this the menu would
 * hide under the popup and its anchor would vanish.
 */
const bubblePopupOpen = ref(false)
const trackBubblePopup = (open: boolean) => {
  bubblePopupOpen.value = open
}

const shouldShowBubbleMenu = ({
  editor: currentEditor,
  element,
  view,
  state,
  from,
  to,
}: {
  editor: TiptapEditor
  element: HTMLElement
  view: EditorView
  state: EditorState
  from: number
  to: number
}) => {
  const isEmptyTextBlock =
    !state.doc.textBetween(from, to).length && isTextSelection(state.selection)
  return (
    (view.hasFocus() ||
      element.contains(document.activeElement) ||
      bubblePopupOpen.value) &&
    !state.selection.empty &&
    !isEmptyTextBlock &&
    currentEditor.isEditable
  )
}

/** Alignment belongs to a whole embed row, so it's set on every embed in it. */
const applyEmbedAttrs = (attrs: Record<string, unknown>) => {
  const currentEditor = editor.value
  if (!currentEditor) return
  const { from } = currentEditor.state.selection
  const row =
    "align" in attrs
      ? embedRows(currentEditor.state.doc).find((r) =>
          r.positions.includes(from)
        )
      : undefined
  if (!row) {
    currentEditor.chain().focus().updateAttributes("embed", attrs).run()
    return
  }
  currentEditor
    .chain()
    .focus()
    .command(({ tr }) => {
      for (const pos of row.positions) {
        tr.setNodeAttribute(pos, "align", attrs.align)
      }
      return true
    })
    .run()
}

const handleDragHandleNodeChange = ({
  node,
  pos,
}: {
  node: ProseMirrorNode | null
  pos: number
}) => {
  dragHandleNodePos.value = pos >= 0 ? pos : null
  const blockId = node?.attrs?.id
  dragHandleBlockId.value = typeof blockId === "string" ? blockId : null
}

const selectNodeFromDragHandle = () => {
  const currentEditor = editor.value
  const pos = dragHandleNodePos.value

  if (!currentEditor || pos === null) {
    return
  }

  currentEditor.chain().focus().setNodeSelection(pos).run()
}

/** Copies a deep link to the hovered block (`<current url>#<UniqueID id>`). */
const copyBlockLink = async () => {
  const blockId = dragHandleBlockId.value
  if (!blockId) {
    return
  }

  const url = new URL(window.location.href)
  url.hash = blockId
  try {
    await copyText(url.toString())
    showSuccessToast(t("components.textEditor.blockLinkCopied"), {
      duration: TOAST_DURATION.short,
    })
  } catch {
    showErrorToast(t("components.textEditor.blockLinkCopyFailed"))
  }
}

/**
 * Deep-link landing: scroll to the block whose UniqueID matches the URL hash.
 * Collab docs hydrate asynchronously, so retry on updates until the target
 * exists, then stop for the rest of the session (the hash is an open-time
 * instruction, not live state).
 */
const scrollToHashBlock = (currentEditor: TiptapEditor): boolean => {
  const hash = window.location.hash.slice(1)
  if (!hash.length) {
    return true
  }

  // Paragraphs carry UniqueID's `data-id`; headings TableOfContents' `id`.
  const escaped = CSS.escape(hash)
  const target = currentEditor.view.dom.querySelector(
    `[data-id="${escaped}"], [id="${escaped}"]`
  )
  if (!target) {
    return false
  }

  target.scrollIntoView({ behavior: "auto", block: "start" })
  return true
}

// `originalLevel` (the heading's own level) sizes the bar; `level` (relative
// nesting) indents the row, so an H3 directly under an H1 sits one step in.
const outlineRailItems = computed(() =>
  tableOfContentsItems.value.map((item) => ({
    id: item.id,
    label: item.textContent || t("components.textEditor.untitledHeading"),
    active: item.isActive,
    level: item.originalLevel,
    depth: item.level,
  }))
)

const scrollToTableOfContentsItem = (id: string) => {
  tableOfContentsItems.value
    .find((item) => item.id === id)
    ?.dom.scrollIntoView({
      behavior: "smooth",
      block: "start",
      inline: "nearest",
    })
}
</script>

<template>
  <Teleport defer :to="tocTarget ?? 'body'" :disabled="!tocTarget">
    <OutlineRail
      :items="outlineRailItems"
      :label="t('components.textEditor.tableOfContents')"
      @select="scrollToTableOfContentsItem"
    />
  </Teleport>

  <Teleport
    v-if="editor && findTerm !== null"
    defer
    :to="tocTarget ?? 'body'"
    :disabled="!tocTarget"
  >
    <TextEditorFindBar
      :key="findBarKey"
      :editor="editor"
      :read-only="isReadOnly"
      :initial-term="findTerm"
      @close="findTerm = null"
    />
  </Teleport>

  <EditorContent :editor="editor" />

  <!-- Empty-line AI actions, on Tiptap's default rules (focused, empty
       top-level textblock, editable). Hidden while the AI panel is open. -->
  <FloatingMenu
    v-if="editor && streamAi && !isReadOnly"
    :editor="editor"
    :options="floatingMenuOptions"
  >
    <div
      class="flex items-center gap-0.5 transition-opacity duration-150 ease-out"
      :class="aiMenu?.isOpen && 'pointer-events-none opacity-0'"
      @mousedown.prevent
    >
      <Button
        v-if="hasTextBeforeCaret"
        variant="ghost"
        size="sm"
        class="text-muted-foreground"
        @click="aiMenu?.continueWriting()"
      >
        <IconForward />
        {{ t("components.textEditor.ai.continue") }}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        class="text-muted-foreground"
        @click="openAIMenu"
      >
        <IconSparkles />
        {{ t("components.textEditor.ai.askTitle") }}
      </Button>
    </div>
  </FloatingMenu>

  <!-- Selection formatting only: block types, inserts and alignment live in
       the slash menu. Table/image controls appear only when relevant. -->
  <BubbleMenu
    v-if="editor && !isReadOnly"
    :editor="editor"
    :options="bubbleMenuOptions"
    :should-show="shouldShowBubbleMenu"
  >
    <!-- Same surface as the app's dropdowns/popovers (DropdownMenuContent). -->
    <div
      class="bg-popover text-popover-foreground cn-menu-translucent ring-foreground/5 dark:ring-foreground/10 flex max-w-[calc(100vw-2rem)] items-center gap-1 overflow-x-auto rounded-3xl p-1.5 shadow-lg ring-1 transition-opacity duration-150 ease-out"
      :class="
        (isPointerSelecting || aiMenu?.isOpen) &&
        'pointer-events-none opacity-0'
      "
    >
      <!-- An image is a node selection: marks don't apply, so show only
           its own controls (also keeps the bar short enough to fit). -->
      <template v-if="!editor?.isActive('embed')">
        <template v-if="streamAi">
          <Button
            variant="ghost"
            :title="t('components.textEditor.ai.askTitle')"
            @click="openAIMenu"
          >
            <IconSparkles />
            {{ t("components.textEditor.ai.askTitle") }}
          </Button>

          <Separator orientation="vertical" class="my-2" />
        </template>

        <DropdownMenu @update:open="trackBubblePopup">
          <DropdownMenuTrigger as-child>
            <Button
              variant="ghost"
              :aria-label="t('components.textEditor.blockType')"
              :title="t('components.textEditor.blockType')"
            >
              <component :is="activeBlock.icon" />
              {{ t(activeBlock.labelKey) }}
              <IconChevronDown class="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              v-for="block in BLOCK_TYPES"
              :key="block.id"
              :data-active="block.id === activeBlock.id || undefined"
              class="data-active:bg-accent"
              @click="editor && applyBlockType(editor, block)"
            >
              <component :is="block.icon" />
              {{ t(block.labelKey) }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Separator orientation="vertical" class="my-2" />

        <Toggle
          v-for="mark in MARK_TOGGLES"
          :key="mark.name"
          :aria-label="t(mark.labelKey)"
          :title="t(mark.labelKey)"
          :model-value="editor?.isActive(mark.name)"
          class="aspect-square px-0"
          @click="editor?.chain().focus().toggleMark(mark.name).run()"
        >
          <component
            :is="mark.icon"
            :weight="editor?.isActive(mark.name) ? 'duotone' : 'regular'"
          />
        </Toggle>

        <Separator orientation="vertical" class="my-2" />

        <Toggle
          v-for="align in ALIGNMENTS"
          :key="align.value"
          :aria-label="t(align.labelKey)"
          :title="t(align.labelKey)"
          :model-value="editor?.isActive({ textAlign: align.value })"
          class="aspect-square px-0"
          @click="editor?.chain().focus().toggleTextAlign(align.value).run()"
        >
          <component
            :is="align.icon"
            :weight="
              editor?.isActive({ textAlign: align.value })
                ? 'duotone'
                : 'regular'
            "
          />
        </Toggle>

        <Separator orientation="vertical" class="my-2" />

        <TextEditorColorPicker
          :colors="TEXT_COLORS"
          :active-color="
            (editor?.getAttributes('textStyle').color as string | undefined) ??
            null
          "
          :title="t('components.textEditor.textColorTitle')"
          @select="editor?.chain().focus().setColor($event).run()"
          @clear="editor?.chain().focus().unsetColor().run()"
        >
          <template #trigger>
            <IconPalette />
          </template>
        </TextEditorColorPicker>

        <TextEditorColorPicker
          :colors="HIGHLIGHT_COLORS"
          :active-color="
            (editor?.getAttributes('highlight').color as string | undefined) ??
            null
          "
          :title="t('components.textEditor.highlightTitle')"
          @select="
            editor?.chain().focus().setHighlight({ color: $event }).run()
          "
          @clear="editor?.chain().focus().unsetHighlight().run()"
        >
          <template #trigger>
            <IconHighlighter />
          </template>
        </TextEditorColorPicker>

        <TextEditorColorPicker
          :colors="HIGHLIGHT_COLORS"
          :active-color="
            (editor?.getAttributes('textStyle').backgroundColor as
              string | undefined) ?? null
          "
          :title="t('components.textEditor.backgroundColorTitle')"
          @select="editor?.chain().focus().setBackgroundColor($event).run()"
          @clear="editor?.chain().focus().unsetBackgroundColor().run()"
        >
          <template #trigger>
            <IconPaintBucket />
          </template>
        </TextEditorColorPicker>

        <DropdownMenu @update:open="trackBubblePopup">
          <DropdownMenuTrigger as-child>
            <Button
              variant="ghost"
              size="icon"
              :aria-label="t('components.textEditor.textStyle')"
              :title="t('components.textEditor.textStyle')"
            >
              <IconALargeSmall />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {{ t("components.textEditor.fontSize") }}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem
                  @click="editor?.chain().focus().unsetFontSize().run()"
                >
                  {{ t("components.textEditor.fontDefault") }}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  v-for="size in FONT_SIZES"
                  :key="size"
                  @click="editor?.chain().focus().setFontSize(size).run()"
                >
                  {{ size }}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {{ t("components.textEditor.fontFamily") }}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem
                  @click="editor?.chain().focus().unsetFontFamily().run()"
                >
                  {{ t("components.textEditor.fontDefault") }}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  v-for="family in FONT_FAMILIES"
                  :key="family.id"
                  :style="{ fontFamily: family.value }"
                  @click="
                    editor?.chain().focus().setFontFamily(family.value).run()
                  "
                >
                  {{ t(family.labelKey) }}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {{ t("components.textEditor.lineHeight") }}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem
                  @click="editor?.chain().focus().unsetLineHeight().run()"
                >
                  {{ t("components.textEditor.fontDefault") }}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  v-for="height in LINE_HEIGHTS"
                  :key="height"
                  @click="editor?.chain().focus().setLineHeight(height).run()"
                >
                  {{ height }}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              :model-value="editor?.isActive('subscript')"
              @select="editor?.chain().focus().toggleSubscript().run()"
            >
              {{ t("components.textEditor.subscript") }}
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              :model-value="editor?.isActive('superscript')"
              @select="editor?.chain().focus().toggleSuperscript().run()"
            >
              {{ t("components.textEditor.superscript") }}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Separator orientation="vertical" class="my-2" />

        <Button
          variant="ghost"
          size="icon"
          :aria-label="t('components.textEditor.link')"
          :title="t('components.textEditor.link')"
          @click="openLinkDialog"
        >
          <IconLink />
        </Button>
        <Button
          v-if="editor?.isActive('link')"
          variant="ghost"
          size="icon"
          :aria-label="t('components.textEditor.unlink')"
          :title="t('components.textEditor.unlink')"
          @click="
            editor?.chain().focus().extendMarkRange('link').unsetLink().run()
          "
        >
          <IconUnlink />
        </Button>
      </template>

      <Separator
        v-if="editor?.isActive('table') && !editor?.isActive('embed')"
        orientation="vertical"
      />

      <DropdownMenu
        v-if="editor?.isActive('table')"
        @update:open="trackBubblePopup"
      >
        <DropdownMenuTrigger as-child>
          <Button
            variant="ghost"
            size="icon"
            :aria-label="t('components.textEditor.tableTitle')"
            :title="t('components.textEditor.tableTitle')"
          >
            <IconTable />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel class="text-xs">{{
            t("components.textEditor.tableTitle")
          }}</DropdownMenuLabel>
          <DropdownMenuItem
            @click="editor?.chain().focus().addRowBefore().run()"
          >
            {{ t("components.textEditor.tableAddRowAbove") }}
          </DropdownMenuItem>
          <DropdownMenuItem
            @click="editor?.chain().focus().addRowAfter().run()"
          >
            {{ t("components.textEditor.tableAddRowBelow") }}
          </DropdownMenuItem>
          <DropdownMenuItem
            @click="editor?.chain().focus().addColumnBefore().run()"
          >
            {{ t("components.textEditor.tableAddColumnLeft") }}
          </DropdownMenuItem>
          <DropdownMenuItem
            @click="editor?.chain().focus().addColumnAfter().run()"
          >
            {{ t("components.textEditor.tableAddColumnRight") }}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem @click="editor?.chain().focus().deleteRow().run()">
            {{ t("components.textEditor.tableDeleteRow") }}
          </DropdownMenuItem>
          <DropdownMenuItem
            @click="editor?.chain().focus().deleteColumn().run()"
          >
            {{ t("components.textEditor.tableDeleteColumn") }}
          </DropdownMenuItem>
          <DropdownMenuItem
            @click="editor?.chain().focus().deleteTable().run()"
          >
            {{ t("components.textEditor.tableDeleteTable") }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <template v-if="editor?.isActive('embed')">
        <Button
          variant="ghost"
          size="icon"
          :aria-label="t('components.textEditor.editEmbed')"
          :title="t('components.textEditor.editEmbed')"
          @click="editEmbed"
        >
          <IconPencil />
        </Button>
        <Toggle
          v-for="align in ALIGNMENTS"
          :key="align.value"
          :aria-label="t(align.labelKey)"
          :title="t(align.labelKey)"
          :model-value="editor.getAttributes('embed').align === align.value"
          class="aspect-square px-0"
          @click="
            applyEmbedAttrs({
              align:
                editor.getAttributes('embed').align === align.value
                  ? null
                  : align.value,
            })
          "
        >
          <component
            :is="align.icon"
            :weight="
              editor.getAttributes('embed').align === align.value
                ? 'duotone'
                : 'regular'
            "
          />
        </Toggle>
        <Select
          :model-value="String(editor.getAttributes('embed').width || '100%')"
          @update:open="trackBubblePopup"
          @update:model-value="applyEmbedAttrs({ width: $event })"
        >
          <SelectTrigger class="hover:bg-muted bg-transparent tabular-nums">
            <SelectValue :placeholder="t('components.textEditor.widthLabel')" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem
                v-for="width in EMBED_WIDTHS"
                :key="width"
                :value="width"
              >
                {{ width }}
              </SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </template>
    </div>
  </BubbleMenu>

  <TextEditorTableHandles v-if="editor && !isReadOnly" :editor="editor" />

  <DragHandle
    v-if="editor && !isReadOnly"
    :editor="editor"
    :on-node-change="handleDragHandleNodeChange"
  >
    <div class="mr-2 flex items-center gap-1">
      <Button
        v-if="dragHandleBlockId"
        variant="outline"
        size="icon"
        class="size-6"
        :aria-label="t('components.textEditor.copyBlockLink')"
        :title="t('components.textEditor.copyBlockLink')"
        @click.stop="copyBlockLink"
      >
        <IconLink2 />
      </Button>
      <Button
        variant="outline"
        size="icon"
        class="size-6"
        :aria-label="t('components.textEditor.selectBlock')"
        :title="t('components.textEditor.selectBlock')"
        @click.stop="selectNodeFromDragHandle"
      >
        <IconGripVertical />
      </Button>
    </div>
  </DragHandle>

  <TextEditorCommandPanel
    :open="Boolean(slashPanelState)"
    :items="slashPanelState?.items ?? []"
    :selected-index="slashPanelState?.selectedIndex ?? 0"
    :get-rect="slashPanelState?.getRect"
    :context-element="editor?.view.dom"
    :panel-id="slashPanelId"
    :label="t('components.textEditor.slashCommands')"
    :empty-text="t('components.textEditor.noCommands')"
    @select="slashPanelState?.execute($event)"
    @hover="slashPanelState?.hover($event)"
  />

  <TextEditorCommandPanel
    :open="Boolean(emojiPanelState)"
    :items="emojiPanelState?.items ?? []"
    :selected-index="emojiPanelState?.selectedIndex ?? 0"
    :get-rect="emojiPanelState?.getRect"
    :context-element="editor?.view.dom"
    :panel-id="emojiPanelId"
    :label="t('components.textEditor.emojiSuggestions')"
    :empty-text="t('components.textEditor.noEmojis')"
    @select="emojiPanelState?.execute($event)"
    @hover="emojiPanelState?.hover($event)"
  />

  <TextEditorCommandPanel
    :open="Boolean(mentionPanelState)"
    :items="mentionPanelState?.items ?? []"
    :selected-index="mentionPanelState?.selectedIndex ?? 0"
    :get-rect="mentionPanelState?.getRect"
    :context-element="editor?.view.dom"
    :panel-id="mentionPanelId"
    :label="t('components.textEditor.mentionSuggestions')"
    :empty-text="t('components.textEditor.noMentions')"
    @select="mentionPanelState?.execute($event)"
    @hover="mentionPanelState?.hover($event)"
  />

  <TextEditorAIMenu
    v-if="editor && streamAi && !isReadOnly"
    ref="aiMenu"
    :editor="editor"
    :stream-ai="streamAi"
  />

  <TextEditorLinkDialog
    v-model:open="isLinkDialogOpen"
    :initial-href="linkDialogHref"
    @submit="applyLinkFromDialog"
    @remove="removeLinkFromDialog"
  />

  <TextEditorEmbedDialog
    v-model:open="isEmbedDialogOpen"
    :upload-file="uploadFile"
    :src="embedTarget?.src ?? null"
    :alt="embedTarget?.alt ?? null"
    @submit="submitEmbedFromDialog"
  />

  <TextEditorMathDialog
    v-model:open="isMathDialogOpen"
    :initial-latex="mathTarget.latex"
    :editing="mathTarget.pos !== null"
    @submit="applyMathFromDialog"
    @remove="removeMathFromDialog"
  />
</template>

<style scoped>
/* The editor DOM is created by ProseMirror at runtime, so it never carries
   this component's scope attribute — and Vue 3.5 scopes every NESTED selector
   too, which left this whole block dead. `:deep()` anchors on EditorContent's
   root (which does get the attribute) and leaves everything inside unscoped. */
:deep(.tiptap) {
  /* One corner for every boxed block (embeds, code, tables, callouts,
     toggles, AI diffs) and the block selection ring. 14px, the house
     `rounded-in-overlay/2`, not the 26px surface role: the shortest boxes
     (a 42px file card or closed toggle) would turn into capsules. */
  --block-radius: calc(var(--radius-overlay) - var(--spacing) * 2);

  min-height: 100%;
  font-synthesis: style;

  em,
  i {
    font-style: italic;
  }

  :first-child {
    margin-top: 0;
  }

  /* Placeholder extension marks only the empty block holding the caret (or
     the empty doc's first block). Floated with no height so the caret sits
     at the line start and clicks land in the block. */
  .is-empty[data-placeholder]::before {
    animation: placeholder-in 160ms ease-out;
    color: var(--muted-foreground);
    content: attr(data-placeholder);
    float: left;
    height: 0;
    pointer-events: none;
  }

  ul,
  ol {
    margin: 1.25rem 0.8rem;
    padding: 0 1rem;

    li p {
      margin-top: 0.25rem;
      margin-bottom: 0.25rem;
    }
  }

  [data-type="taskList"] {
    list-style: none;
    margin: 1.25rem 0;
    margin-left: 0;
    padding: 0;

    > li {
      display: flex;
      align-items: flex-start;
      gap: 0.625rem;
      margin: 0.25rem 0;
      padding: 0;

      > label {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: center;
        position: relative;
        width: 1rem;
        height: 1rem;
        /* Optically centers the 1rem box on the first prose-sm text line
           (24px line box) so wrapped items keep the box on line one. */
        margin-top: 0.25rem;
        user-select: none;
        cursor: pointer;

        /* The box is the real checkbox (Tiptap's inner <span> is now a
           visually-hidden screen-reader label, so it can't carry visuals).
           Mirrors ui/checkbox Checkbox.vue: size-4 rounded-[5px] border-input
           shadow-xs dark:bg-input/30, checked -> primary, focus-visible ->
           3px ring-ring/50. Only the shadow transitions. */
        input[type="checkbox"] {
          appearance: none;
          width: 1rem;
          height: 1rem;
          margin: 0;
          border: 1px solid var(--input);
          border-radius: 5px;
          box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
          cursor: pointer;
          outline: none;
          transition: box-shadow 0.15s ease;

          :where(.dark, [data-theme="dark"]) & {
            background-color: color-mix(
              in oklab,
              var(--input) 30%,
              transparent
            );
          }

          &:focus-visible {
            border-color: var(--ring);
            box-shadow: 0 0 0 3px
              color-mix(in oklab, var(--ring) 50%, transparent);
          }

          &:checked {
            border-color: var(--primary);
            background-color: var(--primary);
          }

          &:disabled {
            opacity: 0.5;
            cursor: not-allowed;
          }
        }

        /* size-3.5 lucide check, drawn over the box (inputs can't host
           pseudo-elements in every engine). */
        &::after {
          content: "";
          position: absolute;
          inset: 0;
          background-color: var(--primary-foreground);
          mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E")
            center / 0.875rem no-repeat;
          pointer-events: none;
          transform: scale(0);
        }

        &:has(input:checked)::after {
          transform: scale(1);
        }
      }

      > div {
        flex: 1 1 auto;
        min-width: 0;
      }

      p {
        margin-top: 0.125rem;
        margin-bottom: 0.125rem;
      }
    }

    li ul,
    li ol {
      margin-top: 0.4rem;
      margin-bottom: 0.2rem;
    }
  }

  /* Embed: an image or a YouTube video on its own, a file over a bar with
     its name and Open button, in one bordered box; a file with no preview
     is the bar alone (a card). Width and alignment are the node's: no
     alignment (and "left") sits at the start, like unaligned text. */
  .editor-embed {
    border: 1px solid var(--border);
    border-radius: var(--block-radius);
    margin: 1.25rem 0;
    max-width: 100%;
    overflow: clip;
    position: relative;

    &[data-align="center"] {
      margin-inline: auto;
    }

    &[data-align="right"] {
      margin-left: auto;
    }

    .editor-embed-media {
      background: var(--muted);
      border: 0;
      display: block;
      margin: 0;
      max-height: 32rem;
      width: 100%;
    }

    iframe.editor-embed-media {
      height: 32rem;
    }

    &[data-kind="youtube"] iframe.editor-embed-media {
      aspect-ratio: 16 / 9;
      height: auto;
    }

    audio.editor-embed-media {
      background: transparent;
      padding: 0.5rem;
    }

    /* An image keeps its own proportions at any width. */
    img.editor-embed-media {
      background: transparent;
      height: auto;
      max-height: none;
    }

    .editor-embed-bar {
      align-items: center;
      color: var(--muted-foreground);
      display: flex;
      font-size: 0.875rem;
      gap: 0.5rem;
      /* Room either side for the resize handles' strips. */
      padding: 0.25rem 0.75rem;
    }

    &:not([data-kind="file"]) .editor-embed-bar {
      border-top: 1px solid var(--border);
    }

    .editor-embed-name {
      color: var(--foreground);
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* Resize handles (TextEditorEmbed.vue): a strip inside each free edge,
       clear of the box's clip, holding a short bar with round caps. Shown
       on hover and while selected or dragging; the bar takes the ring
       colour while it's being dragged. A thin background edge keeps it
       readable over any image. */
    .editor-embed-handle {
      align-items: center;
      bottom: 0;
      cursor: ew-resize;
      display: flex;
      justify-content: center;
      opacity: 0;
      position: absolute;
      top: 0;
      touch-action: none;
      transition: opacity 150ms ease;
      width: 0.75rem;
      z-index: 1;

      &[data-side="left"] {
        left: 0;
      }

      &[data-side="right"] {
        right: 0;
      }

      &::before {
        background: color-mix(in oklab, var(--foreground) 55%, transparent);
        border-radius: 9999px;
        box-shadow: 0 0 0 1px
          color-mix(in oklab, var(--background) 70%, transparent);
        content: "";
        height: min(3rem, 50%);
        transition: background-color 150ms ease;
        width: 0.25rem;
      }

      &:hover::before {
        background: var(--foreground);
      }
    }

    &:hover .editor-embed-handle,
    &.ProseMirror-selectednode .editor-embed-handle,
    &[data-resizing] .editor-embed-handle {
      opacity: 1;
    }

    &[data-resizing] .editor-embed-handle::before {
      background: var(--ring);
    }

    /* Selected: the box ring, like a code block. An outline, so its
       corners grow with the offset and stay concentric with the box's. */
    &.ProseMirror-selectednode {
      outline: 2px solid var(--ring);
      outline-offset: 6px;
    }
  }

  /* Mid-drag, any frame (a PDF, a video page) under the pointer would
     take the drag's moves and release; the editor's frames sit it out. */
  &:has(.editor-embed[data-resizing]) iframe {
    pointer-events: none;
  }

  /* Embeds in a row (embedRowsPlugin) flow as inline blocks, each shrunk by
     its share of the 0.75rem gaps so 50% + 50% (or 3 x 33%) fills the row
     exactly. The first one's margin takes --row-shift of the leftover
     space, (1 - sum) x (100% + gap), which places the row left, centre or
     right. */
  .editor-embed.is-in-row {
    display: inline-block;
    margin-left: 0.75rem;
    margin-right: 0;
    vertical-align: top;
    width: calc(
      var(--embed-fraction) * 100% - 0.75rem * (1 - var(--embed-fraction))
    ) !important;

    &.is-row-start {
      margin-left: calc(var(--row-shift, 0) * (100% + 0.75rem));
    }
  }

  /* Callout: a tonal box (no drawn border) with a bare mark on its first
     line; the mark is a button that opens the tone menu
     (TextEditorCallout.vue). Each tone sets its hue; neutral is the code
     block's surface with a muted mark. */
  [data-type="callout"] {
    --callout-hue: var(--muted-foreground);

    background: color-mix(in oklab, var(--muted) 70%, transparent);
    border-radius: var(--block-radius);
    margin: 1.25rem 0;
    padding: 0.75rem 1rem 0.75rem 2.5rem;
    position: relative;

    &:not([data-tone="neutral"]) {
      background: color-mix(in oklab, var(--callout-hue) 12%, transparent);
    }

    &[data-tone="info"] {
      --callout-hue: var(--info);
    }

    &[data-tone="success"] {
      --callout-hue: var(--success);
    }

    &[data-tone="warning"] {
      --callout-hue: var(--warning);
    }

    &[data-tone="danger"] {
      --callout-hue: var(--destructive);
    }

    /* The mark: a bare icon in the hue on a 1.5rem hit area, centred on
       the first line (the padding, then half the line box less half the
       button). */
    .callout-mark {
      align-items: center;
      border-radius: 0.375rem;
      color: var(--callout-hue);
      cursor: pointer;
      display: flex;
      height: 1.5rem;
      inset-inline-start: 0.625rem;
      justify-content: center;
      position: absolute;
      top: calc(0.75rem + (1lh - 1.5rem) / 2);
      width: 1.5rem;

      &:hover,
      &[data-state="open"] {
        background: color-mix(in oklab, var(--callout-hue) 16%, transparent);
      }

      &:focus-visible {
        outline: 2px solid var(--ring);
      }

      &:disabled {
        cursor: default;
      }
    }

    [data-node-view-content] > :first-child {
      margin-top: 0;
    }

    [data-node-view-content] > :last-child {
      margin-bottom: 0;
    }

    /* Selected: the block ring around its box, like a selected toggle. */
    &.ProseMirror-selectednode {
      outline: 2px solid var(--ring);
      outline-offset: 6px;
    }
  }

  /* Toggle block: a chevron button beside the summary line, content under
     the summary. The summary is a <summary> outside <details>, so it still
     defaults to display:list-item and would draw a marker. */
  [data-type="details"] {
    border: 1px solid var(--border);
    border-radius: var(--block-radius);
    display: flex;
    gap: 0.25rem;
    margin: 1.25rem 0;
    padding: 0.5rem 0.75rem 0.5rem 0.5rem;

    /* Selected: the block ring around its box, like a selected embed. */
    &.ProseMirror-selectednode {
      outline: 2px solid var(--ring);
      outline-offset: 6px;
    }

    > div {
      flex: 1;
      min-width: 0;
    }

    summary {
      display: block;
      font-weight: inherit;
      list-style: none;

      &::marker,
      &::-webkit-details-marker {
        display: none;
      }
    }

    [data-type="detailsContent"] > :first-child {
      margin-top: 0.25rem;
    }

    [data-type="detailsContent"] > :last-child {
      margin-bottom: 0;
    }

    /* Full summary-line height, so it's an easy target. */
    > button {
      align-items: center;
      background: transparent;
      border-radius: 0.375rem;
      color: var(--muted-foreground);
      cursor: pointer;
      display: flex;
      flex: none;
      height: 1.5rem;
      justify-content: center;
      padding: 0;
      transition:
        background-color 120ms cubic-bezier(0.23, 1, 0.32, 1),
        color 120ms cubic-bezier(0.23, 1, 0.32, 1);
      width: 1.5rem;

      &:hover {
        background-color: var(--muted);
        color: var(--foreground);
      }

      &:focus-visible {
        box-shadow: 0 0 0 2px color-mix(in oklab, var(--ring) 50%, transparent);
        outline: none;
      }

      &::before {
        background: currentcolor;
        content: "";
        height: 1rem;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m9 6 6 6-6 6'/%3E%3C/svg%3E")
          center / contain no-repeat;
        transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
        width: 1rem;
      }
    }

    &.is-open > button::before {
      transform: rotate(90deg);
    }
  }

  /* The wrapper is the table's box: its border and corner, clipping the
     grid (it already scrolls wide tables). Cells drop their outer sides so
     the edge isn't drawn twice. */
  .tableWrapper {
    border: 1px solid var(--border);
    border-radius: var(--block-radius);
    margin: 1rem 0;
    overflow-x: auto;
  }

  tr:first-child > * {
    border-top: 0;
  }

  tr:last-child > * {
    border-bottom: 0;
  }

  tr > :first-child {
    border-left: 0;
  }

  tr > :last-child {
    border-right: 0;
  }

  /* Whole table picked with the grip: the cell-range ring around every
     cell, over the outer grid line. An outline, not an ::after overlay: the
     wrapper scrolls wide tables, which would clip and move an overlay. */
  .tableWrapper.ProseMirror-selectednode {
    outline: 2px solid var(--ring);
    outline-offset: -1px;
  }

  table {
    border-collapse: collapse;
    /* prose-sm shrinks tables to 0.857em / 1.5; cells read as body text. */
    font-size: inherit;
    line-height: inherit;
    margin: 0;
    overflow: hidden;
    table-layout: fixed;
    width: 100%;
  }

  th,
  td {
    border: 1px solid var(--border);
    box-sizing: border-box;
    min-width: 1em;
    padding: 0.5rem 0.625rem;
    position: relative;
    vertical-align: top;
  }

  th {
    background: color-mix(in oklab, var(--muted) 80%, transparent);
    font-weight: 600;
    text-align: left;
  }

  th p,
  td p {
    margin: 0;
  }

  /* Selected cells: the same ring as a selected block, drawn once around
     the whole range (each cell draws only its outer sides, from
     CellSelectionEdges) and over the grid line. */
  .selectedCell::after {
    border: 0 solid var(--ring);
    content: "";
    inset: -1px;
    pointer-events: none;
    position: absolute;
    z-index: 1;
  }

  .selectedCell[data-cell-edges~="top"]::after {
    border-top-width: 2px;
  }

  .selectedCell[data-cell-edges~="right"]::after {
    border-right-width: 2px;
  }

  .selectedCell[data-cell-edges~="bottom"]::after {
    border-bottom-width: 2px;
  }

  .selectedCell[data-cell-edges~="left"]::after {
    border-left-width: 2px;
  }

  /* At the table's edge the ring sits inside the wrapper's clip (that
     side has no grid line to cover) and follows its corner. */
  tr:first-child > .selectedCell::after {
    top: 0;
  }

  tr:last-child > .selectedCell::after {
    bottom: 0;
  }

  tr > .selectedCell:first-child::after {
    left: 0;
  }

  tr > .selectedCell:last-child::after {
    right: 0;
  }

  tr:first-child > .selectedCell:first-child::after {
    border-top-left-radius: calc(var(--block-radius) - 1px);
  }

  tr:first-child > .selectedCell:last-child::after {
    border-top-right-radius: calc(var(--block-radius) - 1px);
  }

  tr:last-child > .selectedCell:first-child::after {
    border-bottom-left-radius: calc(var(--block-radius) - 1px);
  }

  tr:last-child > .selectedCell:last-child::after {
    border-bottom-right-radius: calc(var(--block-radius) - 1px);
  }

  /* Straddles the column line, so its right half lies over the next cell;
     above the cells (and the selection ring), or a header cell's fill
     paints over that half. */
  .column-resize-handle {
    background: var(--ring);
    bottom: -2px;
    pointer-events: none;
    position: absolute;
    right: -2px;
    top: 0;
    width: 4px;
    z-index: 2;
  }

  pre {
    background: color-mix(in oklab, var(--muted) 70%, transparent);
    border-radius: var(--block-radius);
    color: var(--foreground);
    font-family: var(--font-mono);
    margin: 1rem 0;
    overflow-x: auto;
    padding: 0.75rem 0.9rem;
  }

  /* The code-block NodeView wrapper draws the border and radius; keep the
     pre inside it flat so the surface reads as one box. */
  .code-block > pre {
    border-radius: 0;
    margin: 0;
  }

  /* Selected (the NodeView wrapper takes the class, not the pre): the
     block ring around its box, like a selected embed. An outline, since
     the wrapper clips its overflow. */
  .code-block.ProseMirror-selectednode {
    outline: 2px solid var(--ring);
    outline-offset: 6px;
  }

  code {
    background: color-mix(in oklab, var(--muted) 70%, transparent);
    border-radius: 0.25rem;
    font-size: 0.85em;
    /* prose sets 600 and its own ink; the mark is the mono face + fill,
       so a user's text colour still reaches it. */
    color: inherit;
    font-weight: inherit;
    padding: 0.1rem 0.35rem;

    /* prose draws literal backticks around inline code: text the
       document doesn't contain. */
    &::before,
    &::after {
      content: none;
    }
  }

  /* prose's quote voice (italic, 500, darker ink, curly quotes injected
     around the first/last paragraph) isn't in the document: a quote is
     body text set off by its rule, styled only by what the user applies. */
  blockquote {
    color: inherit;
    font-style: normal;
    font-weight: inherit;

    p::before,
    p::after {
      content: none;
    }
  }

  /* Links keep prose's colour and underline but not its 500 weight, which
     changed the width of linked words. */
  a {
    font-weight: inherit;
  }

  pre code {
    background: transparent;
    padding: 0;
  }

  /* Inline formula: an inline-block so its box wraps the whole formula
     (fractions and powers overhang an inline box). Selected: the block
     ring, held 2px out, since a block's 6px would reach the lines above
     and below. ponytail: unbreakable, so a formula wider than the column
     overflows; split it if that ever matters. */
  [data-type="inline-math"] {
    display: inline-block;
    max-width: 100%;

    &.ProseMirror-selectednode {
      border-radius: 0.25rem;
      outline: 2px solid var(--ring);
      outline-offset: 2px;
    }
  }

  /* Mentions are atoms: the chip reads as the name and the caret never
     enters it (Backspace removes it whole). */
  .mention {
    background: color-mix(in oklab, var(--primary) 12%, transparent);
    border-radius: 0.375rem;
    box-decoration-break: clone;
    color: var(--foreground);
    font-weight: 500;
    padding: 0.05rem 0.25rem;

    /* Selected: the inline formula's ring, around the chip (its corners
       follow the chip's). */
    &.ProseMirror-selectednode {
      outline: 2px solid var(--ring);
      outline-offset: 2px;
    }
  }

  /* FindAndReplace decorations (its own CSS is off so these follow the
     theme): every match tinted, the current one stronger. */
  .find-and-replace-result {
    background: color-mix(in oklab, var(--primary) 22%, transparent);
    border-radius: 2px;
  }

  .find-and-replace-result-current {
    background: color-mix(in oklab, var(--primary) 45%, transparent);
    box-shadow: 0 0 0 1px color-mix(in oklab, var(--primary) 80%, transparent);
  }

  /* A whole block picked with the grip handle, or with Cmd/Ctrl-click
     (ProseMirror's node-select click: the innermost block, then each parent
     on repeat), at any depth: the same ring as a selected embed, since a
     node selection has no native highlight. Drawn as an overlay, not an
     outline, so it can reach past list markers: "10." and up overhang the
     list's box and an outline would cut through them. :where() keeps
     this at zero specificity, so the adjustments below always win. */
  &
    :where(
      p,
      h1,
      h2,
      h3,
      h4,
      h5,
      h6,
      ul,
      ol,
      li,
      blockquote,
      hr,
      [data-type="block-math"]
    ).ProseMirror-selectednode {
    position: relative;

    &::after {
      border: 2px solid var(--ring);
      border-radius: var(--block-radius);
      content: "";
      /* 0.5rem from the text on every side. Vertically the line box adds
         half-leading above and below the glyphs, (1lh - 1.3em) / 2 (1.3em
         is this font's glyph height), so it's taken back out: headings,
         body text and lists all land at the same distance. */
      inset-block: calc((1lh - 1.3em) / 2 - 0.5rem);
      inset-inline: -0.5rem;
      pointer-events: none;
      position: absolute;
    }
  }

  /* A rule clips its overflow by default (browser stylesheet), which would
     hide the ring. Its line is its 1px top border, outside the box the
     ring is placed against: 1px more on top centres it. */
  & hr.ProseMirror-selectednode {
    overflow: visible;

    &::after {
      inset-block: calc(-0.5rem - 1px) -0.5rem;
    }
  }

  /* To-do text sits 0.125rem deeper: its paragraph margin can't collapse
     out of the item's flex row. */
  &
    :is(
      ul[data-type="taskList"],
      li[data-checked]
    ).ProseMirror-selectednode::after {
    inset-block: calc((1lh - 1.3em) / 2 + 0.125rem - 0.5rem);
  }

  /* Bulleted and numbered lists sit 0.8rem inside the text column (their
     side margin, above); offsetting by it puts the ring on the same column
     edges as every other block, which also clears the markers. */
  & :is(ol, ul:not([data-type="taskList"])).ProseMirror-selectednode::after {
    inset-inline: calc(-0.8rem - 0.5rem);
  }

  /* An item of either: its list's padding plus the same, so it spans the
     list ring's width and clears its marker. */
  &
    :is(ol, ul:not([data-type="taskList"]))
    > li.ProseMirror-selectednode::after {
    inset-inline: calc(-1rem - 0.8rem - 0.5rem);
  }

  /* Selection extension decoration: keeps the selection visible while focus
     is in the bubble menu or a dialog (native ::selection clears on blur). */
  .selection {
    background: color-mix(in oklab, var(--primary) 18%, transparent);
  }

  /* Deep-link landing offset for block hash targets (UniqueID / TOC ids). */
  [data-id],
  [data-toc-id] {
    scroll-margin-top: 1.5rem;
  }

  &[contenteditable="false"] {
    opacity: 0.7;
  }

  .collaboration-carets__caret {
    border-left: 1px solid #0d0d0d;
    border-right: 1px solid #0d0d0d;
    margin-left: -1px;
    margin-right: -1px;
    pointer-events: none;
    position: relative;
    word-break: normal;
  }

  .collaboration-carets__label {
    border-radius: 2px 2px 2px 0;
    color: #fff;
    font-size: 12px;
    font-style: normal;
    font-weight: 600;
    left: -1px;
    line-height: normal;
    padding: 2px 4px;
    position: absolute;
    top: -1.4em;
    user-select: none;
    white-space: nowrap;
  }
}

@keyframes placeholder-in {
  from {
    opacity: 0;
  }
}
</style>
