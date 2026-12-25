<script lang="ts" setup>
import { BOT_CHAT_EFFORT_LEVELS } from "@/composables/useBotChat"
import type { IBotChatEffort } from "@/types/domain"
import { computed, ref } from "vue"

/**
 * Reasoning-effort row for a dropdown menu. The menu row itself is the
 * accessible control: reka's menu owns Up/Down and swallows Tab, while a
 * focused slider thumb claims all four arrows, so focus is kept on the row
 * (Left/Right step the level) and the inner Slider only serves the pointer.
 */
const effort = defineModel<IBotChatEffort | null>({ required: true })

const { t } = useI18n()

// `null` (provider default) is the first stop: an empty track, no override.
const stops: readonly (IBotChatEffort | null)[] = [
  null,
  ...BOT_CHAT_EFFORT_LEVELS,
]
const lastIndex = stops.length - 1

const index = computed(() => Math.max(stops.indexOf(effort.value), 0))

const label = computed(() => {
  // Explicit map so the i18n-extractor toolchain can discover the keys.
  if (effort.value === "low") return t("ai.effortLow")
  if (effort.value === "medium") return t("ai.effortMedium")
  if (effort.value === "high") return t("ai.effortHigh")
  return t("ai.effortDefault")
})

const description = computed(() => {
  if (effort.value === "low") return t("ai.effortLowDescription")
  if (effort.value === "medium") return t("ai.effortMediumDescription")
  if (effort.value === "high") return t("ai.effortHighDescription")
  return t("ai.effortDefaultDescription")
})
// Closed on Escape by the row itself: reka hands Escape to the topmost layer
// only, so an open tooltip would otherwise cost the menu a second press.
const isDescriptionOpen = ref(false)

const setIndex = (next: number) => {
  effort.value = stops[Math.min(Math.max(next, 0), lastIndex)] ?? null
}

const onSliderUpdate = (value: number[] | undefined) => {
  if (value?.[0] !== undefined) setIndex(value[0])
}

// Reka focuses the thumb on pointer interaction; hand focus back to the row.
// That hop blurs the row, which closes its tooltip, so reopen it here to keep
// the description up while the level changes.
const onRowFocusIn = (event: FocusEvent) => {
  const row = event.currentTarget as HTMLElement
  if (event.target !== row) row.focus({ preventScroll: true })
  isDescriptionOpen.value = true
}
</script>

<template>
  <TooltipProvider>
    <Tooltip v-model:open="isDescriptionOpen" disable-closing-trigger>
      <TooltipTrigger as-child>
        <DropdownMenuItem
          class="flex-col items-stretch"
          role="slider"
          aria-orientation="horizontal"
          :aria-label="t('ai.effort')"
          :aria-valuemin="0"
          :aria-valuemax="lastIndex"
          :aria-valuenow="index"
          :aria-valuetext="label"
          @select.prevent
          @keydown.left.prevent="setIndex(index - 1)"
          @keydown.right.prevent="setIndex(index + 1)"
          @keydown.esc="isDescriptionOpen = false"
          @focusin="onRowFocusIn"
        >
          <span class="flex items-center gap-2">
            {{ t("ai.effort") }}
            <DropdownMenuShortcut class="tracking-normal">
              {{ label }}
            </DropdownMenuShortcut>
          </span>
          <span class="relative flex" aria-hidden="true">
            <Slider
              class="**:data-[slot=slider-track]:h-4"
              :model-value="[index]"
              :min="0"
              :max="lastIndex"
              :step="1"
              @update:model-value="onSliderUpdate"
            />
            <!-- Inset by half the thumb (w-6) so each dot marks a thumb centre. -->
            <span
              class="pointer-events-none absolute inset-x-3 inset-y-0 flex items-center justify-between"
            >
              <span
                v-for="(stop, stopIndex) in stops"
                :key="stop ?? 'default'"
                class="flex w-0 justify-center"
              >
                <span
                  class="size-1 shrink-0 rounded-full"
                  :class="{
                    'bg-primary-foreground/60': stopIndex < index,
                    invisible: stopIndex === index,
                    'bg-muted-foreground/60': stopIndex > index,
                  }"
                />
              </span>
            </span>
          </span>
        </DropdownMenuItem>
      </TooltipTrigger>
      <!-- No exit animation: while content is still fading out, reka lets it
           cancel its own reopening and claim Escape from the menu. -->
      <TooltipContent side="right" class="data-closed:hidden">
        {{ description }}
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
