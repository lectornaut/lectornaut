<script lang="ts" setup>
import type { HTMLAttributes } from "vue"

import { PhDotsThree } from "@phosphor-icons/vue"
import { cn } from "cn"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()
</script>

<template>
  <span
    data-slot="breadcrumb-ellipsis"
    role="presentation"
    aria-hidden="true"
    :class="
      cn('flex size-5 items-center justify-center [&>svg]:size-4', props.class)
    "
  >
    <slot>
      <PhDotsThree />
    </slot>
    <span class="sr-only">More</span>
  </span>
</template>
