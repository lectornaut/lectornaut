<script setup lang="ts">
import {
  IconArrowBigUp,
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconHand,
  IconPointerClick,
} from "@/data/icons"
import type { SplitterResizeHandleProps } from "reka-ui"
import type { HTMLAttributes } from "vue"

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    class?: HTMLAttributes["class"]
    direction?: "horizontal" | "vertical"
    side?: "left" | "right" | "bottom"
    collapsed?: boolean
    disabled?: SplitterResizeHandleProps["disabled"]
    visible?: boolean
    fade?: boolean
    /**
     * Which side of the handle holds the shell's 8px panel gutter: the
     * collapsible panel there pads its content by it (so the gap collapses
     * with the panel), and the handle centres itself on the gap.
     */
    gutter?: "before" | "after"
    /** Fixed-width target (sidebar rail): drag / double click toggles, no resizing. */
    gesture?: boolean
  }>(),
  {
    direction: "horizontal",
    side: "right",
    collapsed: false,
    disabled: false,
    visible: true,
    fade: false,
    gutter: undefined,
    gesture: false,
  }
)

const { t } = useI18n()

// Never disable mid-drag: reka unregisters a disabled handle, so the mouseup
// that ends the drag is lost and the group stays in drag mode with
// `pointer-events: none` on every panel (dead UI). Callers flip `disabled`
// off the collapse the drag itself causes (pinned sidebar), so hold it until
// the drag ends.
const dragging = ref(false)
const isDisabled = computed(() => props.disabled && !dragging.value)

const isVertical = computed(() => props.direction === "vertical")
const expandIcon = computed(() =>
  isVertical.value
    ? IconArrowUp
    : props.side === "left"
      ? IconArrowLeft
      : IconArrowRight
)
const collapseIcon = computed(() =>
  isVertical.value
    ? IconArrowDown
    : props.side === "left"
      ? IconArrowRight
      : IconArrowLeft
)
const expandLabel = computed(() =>
  isVertical.value
    ? t("tooltips.upArrowExpand")
    : props.side === "left"
      ? t("tooltips.leftArrowExpand")
      : t("tooltips.rightArrowExpand")
)
const collapseLabel = computed(() =>
  isVertical.value
    ? t("tooltips.downArrowCollapse")
    : props.side === "left"
      ? t("tooltips.rightArrowCollapse")
      : t("tooltips.leftArrowCollapse")
)
</script>

<template>
  <TooltipProvider>
    <Tooltip>
      <TooltipTrigger as-child>
        <ResizableHandle
          v-show="visible"
          v-motion
          :initial="{ opacity: fade ? 0 : 1 }"
          :enter="{ opacity: 1 }"
          v-bind="$attrs"
          :disabled="isDisabled"
          :data-collapsed="collapsed ? '' : undefined"
          :data-gutter="gutter"
          :data-gesture="gesture ? '' : undefined"
          :class="[
            'layout-resize-handle z-20 bg-transparent after:rounded-full focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-none',
            props.class,
          ]"
          @dragging="dragging = $event"
        />
      </TooltipTrigger>
      <TooltipContent :side="side" class="p-1!">
        <div
          v-if="gesture"
          class="bg-accent/5 flex flex-col gap-2 rounded-lg p-2"
        >
          <span class="flex items-center gap-2">
            <IconHand /> {{ t("tooltips.dragToToggle") }}
          </span>
          <span class="flex items-center gap-2">
            <IconPointerClick /> {{ t("tooltips.doubleClickToggle") }}
          </span>
          <span class="flex items-center gap-2">
            <Component :is="expandIcon" /> {{ expandLabel }}
          </span>
          <span class="flex items-center gap-2">
            <Component :is="collapseIcon" /> {{ collapseLabel }}
          </span>
        </div>
        <div v-else class="flex flex-col gap-1">
          <div class="bg-accent/5 flex flex-col gap-2 rounded-lg p-2">
            <span class="flex items-center gap-2">
              <IconHand /> {{ t("tooltips.dragToResize") }}
            </span>
            <span class="flex items-center gap-2">
              <IconPointerClick /> {{ t("tooltips.doubleClickToggle") }}
            </span>
          </div>
          <div class="bg-accent/5 flex flex-col gap-2 rounded-lg p-2">
            <span class="flex items-center gap-2">
              <Component :is="expandIcon" /> {{ expandLabel }}
            </span>
            <span class="flex items-center gap-2">
              <Component :is="collapseIcon" /> {{ collapseLabel }}
            </span>
            <span class="flex items-center gap-2">
              <IconArrowBigUp /> {{ t("tooltips.shiftLargeSteps") }}
            </span>
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>

<style scoped>
/* Gutter handles take no space: the 8px gap is padding inside the
   collapsible panel on the `gutter` side, so it shrinks in the same flex-grow
   transition as that panel instead of closing on its own afterwards (which
   shifted every other panel a second time). The handle only moves itself,
   with its hit area and hover line, to the centre of that gap; a relative
   offset never touches layout. */
.layout-resize-handle[data-gutter][data-orientation="horizontal"] {
  width: 0;
}

.layout-resize-handle[data-gutter][data-orientation="vertical"] {
  height: 0;
}

.layout-resize-handle[data-gutter="before"][data-orientation="horizontal"] {
  left: calc(var(--spacing) * -1);
}

.layout-resize-handle[data-gutter="after"][data-orientation="horizontal"] {
  left: var(--spacing);
}

.layout-resize-handle[data-gutter="before"][data-orientation="vertical"] {
  top: calc(var(--spacing) * -1);
}

.layout-resize-handle[data-gutter="after"][data-orientation="vertical"] {
  top: var(--spacing);
}

/* Collapsed gutter-side panel: its gap is gone, so the handle sits on the
   shell's clipped edge. Lean half a hover line (2px) into the panel still
   showing instead, or the line ends up wholly outside the clip. For gutter
   handles, `collapsed` means the gutter-side panel. */
.layout-resize-handle[data-gutter="before"][data-collapsed][data-orientation="horizontal"] {
  left: calc(var(--spacing) * 0.5);
}

.layout-resize-handle[data-gutter="after"][data-collapsed][data-orientation="horizontal"] {
  left: calc(var(--spacing) * -0.5);
}

.layout-resize-handle[data-gutter="before"][data-collapsed][data-orientation="vertical"] {
  top: calc(var(--spacing) * 0.5);
}

.layout-resize-handle[data-gutter="after"][data-collapsed][data-orientation="vertical"] {
  top: calc(var(--spacing) * -0.5);
}

.layout-resize-handle[data-gesture] {
  cursor: col-resize;
}

.layout-resize-handle::before {
  content: "";
  position: absolute;
  pointer-events: auto;
}

/* Gesture mode is disabled for reka, which then stops updating its state
   attribute (it can stay "hover" after the drag that collapsed the sidebar):
   ignore it there and use real :hover / :active instead. */
.layout-resize-handle:is(
    :focus-visible,
    [data-resize-handle-state="hover"]:not([data-gesture]),
    [data-gesture]:hover
  )::after {
  background-color: var(--muted);
}

.layout-resize-handle:is(
    [data-resize-handle-state="drag"]:not([data-gesture]),
    [data-gesture]:active
  )::after {
  background-color: var(--foreground);
}

.layout-resize-handle[data-orientation="horizontal"]::before {
  inset: 0 auto 0 50%;
  width: calc(var(--spacing) * 3);
  translate: -50% 0;
}

.layout-resize-handle[data-orientation="horizontal"]:is(
    :focus-visible,
    [data-resize-handle-state="hover"]:not([data-gesture]),
    [data-resize-handle-state="drag"]:not([data-gesture]),
    [data-gesture]:hover,
    [data-gesture]:active
  )::after {
  /* --handle-inset-*: extra offset for a handle taller than its neighbours
     (MainLayout's sidebar handle), so every hover line lines up. */
  top: calc(var(--handle-inset-start, 0px) + var(--spacing) * 6);
  bottom: calc(var(--handle-inset-end, 0px) + var(--spacing) * 6);
}

.layout-resize-handle[data-orientation="horizontal"][data-collapsed] {
  width: 0;
}

.layout-resize-handle[data-orientation="vertical"]::before {
  inset: 50% 0 auto;
  height: calc(var(--spacing) * 3);
  translate: 0 -50%;
}

.layout-resize-handle[data-orientation="vertical"]::after {
  top: 50%;
  bottom: auto;
}

.layout-resize-handle[data-orientation="vertical"]:is(
    :focus-visible,
    [data-resize-handle-state="hover"],
    [data-resize-handle-state="drag"]
  )::after {
  right: calc(var(--spacing) * 6);
  left: calc(var(--spacing) * 6);
  width: auto;
}

.layout-resize-handle[data-orientation="vertical"][data-collapsed] {
  height: 0;
}
</style>
