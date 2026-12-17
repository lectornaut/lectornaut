<script lang="ts" setup>
import { Checkbox } from "@/components/ui/checkbox"
import { IconCheck, IconMinus } from "@/data/icons"

// ui/checkbox only fills `data-checked`; this adds the filled indeterminate
// state (minus glyph) for select-all checkboxes. Props/attrs fall through.
</script>

<template>
  <Checkbox
    v-slot="{ state }"
    class="data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground"
  >
    <IconMinus v-if="state === 'indeterminate'" />
    <IconCheck v-else />
  </Checkbox>
</template>
