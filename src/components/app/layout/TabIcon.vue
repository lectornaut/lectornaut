<script lang="ts" setup>
import { resolveTabIcon } from "@/helpers/tabIcons"
import type { LayoutTabIndicator } from "@/types/layout"

const props = withDefaults(
  defineProps<{
    fullPath: string
    indicator?: LayoutTabIndicator | null
  }>(),
  {
    indicator: null,
  }
)

// The icon is the indicator: tinted by tone (neutral keeps the tab's own text
// colour), pulsing for `pulse`, swapped for the spinner for `spin` (which
// stays in the default colour: motion already says it's busy).
const indicatorToneClasses = {
  neutral: "",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
} as const

const resolvedIcon = computed(() => resolveTabIcon(props.fullPath).icon)
const indicatorClass = computed(() => [
  props.indicator
    ? indicatorToneClasses[props.indicator.tone ?? "neutral"]
    : "",
  props.indicator?.pulse && "animate-pulse",
])
</script>

<template>
  <Spinner
    v-if="indicator?.spin"
    class="shrink-0"
    :aria-label="indicator.label"
  />
  <Component
    :is="resolvedIcon"
    v-else
    class="shrink-0"
    :class="indicatorClass"
    :role="indicator ? 'img' : undefined"
    :aria-label="indicator?.label"
  />
</template>
