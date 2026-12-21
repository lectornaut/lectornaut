<script setup lang="ts">
/**
 * Callout node view: the box's mark is a button that opens the tone menu;
 * the blocks beside it stay editable. Box and hue styles live with the
 * editor's other block styles (`[data-type="callout"]` in TextEditor.vue).
 */
import { CALLOUT_TONES, type CalloutTone } from "@lectornaut/shared/callout"
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from "@tiptap/vue-3"
import { computed, type Component } from "vue"
import { useI18n } from "vue-i18n"

import {
  IconCheckCircle,
  IconCircleAlert,
  IconInfo,
  IconTriangleAlert,
} from "@/data/icons"

const props = defineProps(nodeViewProps)
const { t } = useI18n()

const TONE_ICONS: Record<CalloutTone, Component> = {
  neutral: IconInfo,
  info: IconInfo,
  success: IconCheckCircle,
  warning: IconTriangleAlert,
  danger: IconCircleAlert,
}

const tone = computed(() => props.node.attrs.tone as CalloutTone)

/** On close, send focus back to the text (where the caret was) rather than
 *  leaving it on the mark, which would swallow the next keystrokes. */
const refocusText = (event: Event) => {
  event.preventDefault()
  props.editor.commands.focus(undefined, { scrollIntoView: false })
}
</script>

<template>
  <NodeViewWrapper data-type="callout" :data-tone="tone">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <button
          type="button"
          contenteditable="false"
          class="callout-mark"
          :aria-label="t('components.textEditor.calloutTone')"
          :title="t('components.textEditor.calloutTone')"
          :disabled="!editor.isEditable"
        >
          <component :is="TONE_ICONS[tone]" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" @close-auto-focus="refocusText">
        <DropdownMenuLabel class="text-xs">{{
          t("components.textEditor.calloutTone")
        }}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          :model-value="tone"
          @update:model-value="updateAttributes({ tone: $event })"
        >
          <DropdownMenuRadioItem
            v-for="option in CALLOUT_TONES"
            :key="option"
            :value="option"
          >
            <component :is="TONE_ICONS[option]" />
            {{ t(`components.textEditor.calloutTones.${option}`) }}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    <NodeViewContent />
  </NodeViewWrapper>
</template>
