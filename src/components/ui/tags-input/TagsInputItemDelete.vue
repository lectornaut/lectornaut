<script setup lang="ts">
import type { TagsInputItemDeleteProps } from "reka-ui"

import type { HTMLAttributes } from "vue"
import { PhX } from "@phosphor-icons/vue"
import { reactiveOmit } from "@vueuse/core"
import { cn } from "cn"
import { TagsInputItemDelete, useForwardProps } from "reka-ui"

const props = defineProps<
  TagsInputItemDeleteProps & { class?: HTMLAttributes["class"] }
>()

const delegatedProps = reactiveOmit(props, "class")

const forwardedProps = useForwardProps(delegatedProps)
</script>

<template>
  <TagsInputItemDelete
    v-bind="forwardedProps"
    :class="cn('mr-1 flex rounded bg-transparent', props.class)"
  >
    <slot>
      <PhX class="h-4 w-4" />
    </slot>
  </TagsInputItemDelete>
</template>
