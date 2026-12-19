<script lang="ts" setup generic="TData extends RowData">
import {
  isEndAligned,
  type AppTableFeatures,
} from "@/components/table/features"
import { IconArrowDown, IconArrowUp, IconEyeOff } from "@/data/icons"
import type { Column, RowData } from "@tanstack/vue-table"

defineProps<{
  column: Column<AppTableFeatures, TData, unknown>
  title: string
}>()

defineOptions({
  inheritAttrs: false,
})
</script>

<template>
  <div v-if="column.getCanSort()">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <DataTableSortButton
          :direction="column.getIsSorted() || null"
          class="data-[state=open]:bg-accent"
          :class="
            isEndAligned(column.columnDef.meta) && '-mr-3 ml-0 flex-row-reverse'
          "
        >
          {{ title }}
        </DataTableSortButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem data-hotkey="a" @click="column.toggleSorting(false)">
          <IconArrowUp />
          Ascending
          <DropdownMenuShortcut>A</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem data-hotkey="d" @click="column.toggleSorting(true)">
          <IconArrowDown />
          Descending
          <DropdownMenuShortcut>D</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-hotkey="h"
          @click="column.toggleVisibility(false)"
        >
          <IconEyeOff />
          Hide
          <DropdownMenuShortcut>H</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
  <div v-else :class="$attrs.class as string">
    {{ title }}
  </div>
</template>
