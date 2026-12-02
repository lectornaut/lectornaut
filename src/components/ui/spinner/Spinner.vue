<script setup lang="ts">
import type { HTMLAttributes } from "vue"

import { PhCircleNotch } from "@phosphor-icons/vue"
import { cn } from "cn"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()
</script>

<template>
  <PhCircleNotch
    role="status"
    aria-label="Loading"
    :class="cn('size-4 animate-spin', props.class)"
  />
</template>
