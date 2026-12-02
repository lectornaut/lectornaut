<script lang="ts" setup>
import { IconChevronLeft } from "@/data/icons"

definePage({
  meta: {
    title: "Page not found",
    description: "This page doesn't exist or has moved.",
    layout: "landing",
  },
})
</script>

<template>
  <div class="grid grow place-items-center p-2">
    <Button variant="link" as-child>
      <RouterLink to="/"> <IconChevronLeft /> Back to Home </RouterLink>
    </Button>
  </div>
</template>
