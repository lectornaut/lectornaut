<script setup lang="ts">
/**
 * Embed node view: an image or a YouTube video on its own; a PDF, video or
 * audio file over a bar with its name and an Open button. A file the browser
 * can't show, or a player that fails to load it (3GP in Chrome, say), is just
 * the bar, as a file card. Every kind takes the node's alignment and width;
 * edge handles drag the width between the same steps as the width menu.
 * Box, row and handle styles live with the editor's other block styles
 * (`.editor-embed` in TextEditor.vue).
 */
import {
  EMBED_WIDTHS,
  embedFileName,
  embedKind,
  embedWidthFraction,
  normalizeEmbedAlign,
  normalizeEmbedWidth,
  safeEmbedSrc,
  youtubePlayerSrc,
  type EmbedKind,
} from "@lectornaut/shared/embed"
import { NodeViewWrapper, nodeViewProps } from "@tiptap/vue-3"
import { computed, ref, watch, type Component } from "vue"
import { useI18n } from "vue-i18n"

import {
  IconExternalLink,
  IconFile,
  IconFileImage,
  IconFileMusic,
  IconFileText,
  IconFileVideo,
  IconYoutube,
} from "@/data/icons"
import { openExternalUrl } from "@/helpers/openExternalUrl"

const props = defineProps(nodeViewProps)
const { t } = useI18n()

const KIND_ICONS: Record<EmbedKind, Component> = {
  pdf: IconFileText,
  video: IconFileVideo,
  audio: IconFileMusic,
  image: IconFileImage,
  youtube: IconYoutube,
  file: IconFile,
}

// Collaborative and agent writes skip the parsers, so check again here.
const src = computed(() => safeEmbedSrc(props.node.attrs.src) ?? "")
const name = computed(
  () => (props.node.attrs.name as string | null) || embedFileName(src.value)
)
// What assistive tech reads: the alt text, else the file's name.
const label = computed(
  () => (props.node.attrs.alt as string | null) || name.value
)
const kind = computed(() => embedKind(src.value, props.node.attrs.type))

// A media element that can't load its file falls back to the card.
const failed = ref(false)
watch(src, () => {
  failed.value = false
})
// A link with no known extension or type (an image CDN's `/1200/800`, say)
// is tried as an image first; one that won't load is a file card.
const shown = computed<EmbedKind>(() => {
  if (failed.value || !src.value) return "file"
  return kind.value === "file" && !props.node.attrs.type ? "image" : kind.value
})
// An image or a video page speaks for itself; files get the name bar.
const hasBar = computed(
  () => shown.value !== "image" && shown.value !== "youtube"
)

// The width being dragged to, shown until the drag ends.
const dragWidth = ref<string | null>(null)

// A % width also exposes its fraction, so embeds in a row (embedRows) can
// size themselves around the gap.
const style = computed(() => {
  const width = dragWidth.value ?? normalizeEmbedWidth(props.node.attrs.width)
  return { width, "--embed-fraction": embedWidthFraction(width) }
})

type Side = "left" | "right"
const align = computed(() => normalizeEmbedAlign(props.node.attrs.align))
// The free edges: both for a centred embed, else the side away from its
// anchor (a left-aligned one grows rightward).
const handleSides = computed<Side[]>(() =>
  align.value === "center"
    ? ["left", "right"]
    : align.value === "right"
      ? ["left"]
      : ["right"]
)

/** The step nearest a share of the column. */
const snapWidth = (fraction: number) =>
  EMBED_WIDTHS.reduce((best, width) =>
    Math.abs(embedWidthFraction(width) - fraction) <
    Math.abs(embedWidthFraction(best) - fraction)
      ? width
      : best
  )

/** Drag an edge: the width snaps to the width menu's steps as the pointer
 *  moves, and lands as one change (one undo step) on release. */
const startResize = (side: Side, event: PointerEvent) => {
  if (event.button !== 0) return
  const handle = event.currentTarget as HTMLElement
  const box = handle.parentElement
  const column = box?.parentElement
  if (!box || !column) return
  event.preventDefault()
  const columnStyle = getComputedStyle(column)
  const columnWidth =
    column.clientWidth -
    parseFloat(columnStyle.paddingLeft) -
    parseFloat(columnStyle.paddingRight)
  const rect = box.getBoundingClientRect()
  const widthAt = (x: number) =>
    align.value === "center"
      ? 2 * Math.abs(x - (rect.left + rect.width / 2))
      : side === "right"
        ? x - rect.left
        : rect.right - x

  // Followed on the window: a frame under the pointer (a PDF, a video page)
  // would take the moves and the release, and the drag would never end.
  // While dragging, the editor's frames ignore the pointer (`[data-resizing]`
  // in TextEditor.vue), and a lost capture ends the drag too.
  handle.setPointerCapture(event.pointerId)
  dragWidth.value = normalizeEmbedWidth(props.node.attrs.width)
  const move = (moveEvent: PointerEvent) => {
    dragWidth.value = snapWidth(widthAt(moveEvent.clientX) / columnWidth)
  }
  const end = () => {
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", end)
    window.removeEventListener("pointercancel", end)
    handle.removeEventListener("lostpointercapture", end)
    if (dragWidth.value === null) return
    const width = dragWidth.value
    dragWidth.value = null
    if (width && width !== normalizeEmbedWidth(props.node.attrs.width)) {
      props.updateAttributes({ width })
    }
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", end)
  window.addEventListener("pointercancel", end)
  handle.addEventListener("lostpointercapture", end)
}
</script>

<template>
  <NodeViewWrapper
    class="editor-embed"
    data-type="embed"
    :data-kind="shown"
    :data-align="align"
    :data-resizing="dragWidth !== null || undefined"
    :style="style"
  >
    <iframe
      v-if="shown === 'youtube'"
      :src="youtubePlayerSrc(src) ?? undefined"
      :title="label"
      class="editor-embed-media"
      allow="autoplay; encrypted-media; picture-in-picture"
      allowfullscreen
    />
    <iframe
      v-else-if="shown === 'pdf'"
      :src="src"
      :title="label"
      class="editor-embed-media"
    />
    <video
      v-else-if="shown === 'video'"
      :src="src"
      :aria-label="label"
      class="editor-embed-media"
      controls
      preload="metadata"
      @error="failed = true"
    />
    <audio
      v-else-if="shown === 'audio'"
      :src="src"
      :aria-label="label"
      class="editor-embed-media"
      controls
      preload="metadata"
      @error="failed = true"
    />
    <img
      v-else-if="shown === 'image'"
      :src="src"
      :alt="label"
      class="editor-embed-media"
      @error="failed = true"
    />
    <div v-if="hasBar" class="editor-embed-bar" contenteditable="false">
      <component :is="KIND_ICONS[kind]" />
      <span class="editor-embed-name" :title="name">{{ name }}</span>
      <Button
        variant="ghost"
        size="icon-sm"
        :aria-label="t('components.textEditor.embedOpen')"
        :title="t('components.textEditor.embedOpen')"
        :disabled="!src"
        @click="openExternalUrl(src)"
      >
        <IconExternalLink />
      </Button>
    </div>
    <!-- Pointer-only: the width menu is the keyboard way to resize. -->
    <template v-if="editor.isEditable">
      <span
        v-for="side in handleSides"
        :key="side"
        class="editor-embed-handle"
        :data-side="side"
        contenteditable="false"
        draggable="false"
        aria-hidden="true"
        @pointerdown="startResize(side, $event)"
        @mousedown.prevent.stop
      />
    </template>
  </NodeViewWrapper>
</template>
