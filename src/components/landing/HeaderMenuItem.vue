<script lang="ts" setup>
import type { Component } from "vue"
import { RouterLink } from "vue-router"

const props = defineProps<{
  item: {
    id: string
    url: string
    icon: Component
    style: { text: string }
  }
}>()

const { t } = useI18n()

const isExternal = computed(() => props.item.url.startsWith("https://"))
</script>

<template>
  <NavigationMenuLink as-child class="items-start gap-3">
    <Component
      :is="isExternal ? 'a' : RouterLink"
      v-bind="isExternal ? { href: item.url } : { to: item.url }"
    >
      <Component
        :is="item.icon"
        class="mt-0.5 shrink-0"
        :class="item.style.text"
      />
      <span class="flex min-w-0 flex-col gap-0.5">
        <span class="font-medium">
          {{ t(`landing.menu.items.${item.id}.title`) }}
        </span>
        <span class="text-muted-foreground text-xs">
          {{ t(`landing.menu.items.${item.id}.description`) }}
        </span>
      </span>
    </Component>
  </NavigationMenuLink>
</template>
