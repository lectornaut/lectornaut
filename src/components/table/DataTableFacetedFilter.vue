<script lang="ts" setup generic="TData extends RowData">
import type { AppTableFeatures } from "@/components/table/features"
import { IconCirclePlus } from "@/data/icons"
import type { Column, RowData } from "@tanstack/vue-table"
import type { Component } from "vue"

const { t } = useI18n()

const props = defineProps<{
  column?: Column<AppTableFeatures, TData, unknown>
  title?: string
  options: {
    label: string
    value: string
    icon?: Component
  }[]
}>()

const facets = computed(() => props.column?.getFacetedUniqueValues())
const selectedValues = computed(
  () => new Set(props.column?.getFilterValue() as string[])
)
const allSelected = computed(
  () =>
    props.options.length > 0 &&
    props.options.every((option) => selectedValues.value.has(option.value))
)
const selectAllState = computed(() =>
  allSelected.value
    ? true
    : props.options.some((option) => selectedValues.value.has(option.value))
      ? "indeterminate"
      : false
)

// Select all means every option, so it hides while a search narrows the list.
const search = ref("")

function toggleAll() {
  props.column?.setFilterValue(
    allSelected.value ? undefined : props.options.map((option) => option.value)
  )
}
</script>

<template>
  <!-- The search box empties when the content unmounts; keep search in step. -->
  <Popover @update:open="!$event && (search = '')">
    <PopoverTrigger as-child>
      <Button variant="outline" class="data-[state=open]:bg-accent">
        <IconCirclePlus />
        {{ title }}
        <template v-if="selectedValues.size > 0">
          <Separator orientation="vertical" />
          <Badge variant="secondary" class="lg:hidden">
            {{ selectedValues.size }}
          </Badge>
          <div class="hidden gap-1 lg:flex">
            <Badge v-if="selectedValues.size > 2" variant="secondary">
              {{
                t("components.dataTable.selectedCount", {
                  count: selectedValues.size,
                })
              }}
            </Badge>
            <template v-else>
              <Badge
                v-for="option in options.filter((option) =>
                  selectedValues.has(option.value)
                )"
                :key="option.value"
                variant="secondary"
              >
                {{ option.label }}
              </Badge>
            </template>
          </div>
        </template>
      </Button>
    </PopoverTrigger>
    <PopoverContent class="p-0">
      <Command highlight-on-hover>
        <CommandInput
          :placeholder="title"
          class="placeholder:text-muted-foreground border-none bg-transparent focus:border-inherit focus:ring-0"
          @update:model-value="search = String($event ?? '')"
        />
        <CommandList>
          <CommandEmpty>{{ t("components.dataTable.noResults") }}</CommandEmpty>
          <CommandGroup>
            <CommandItem
              v-if="!search"
              :value="{ label: t('components.dataTable.selectAll') }"
              class="data-highlighted:bg-muted data-highlighted:text-foreground data-highlighted:**:[svg]:text-foreground"
              @select="toggleAll"
            >
              <DataTableCheckbox
                :model-value="selectAllState"
                class="[&_svg]:text-primary-foreground!"
              />
              {{ t("components.dataTable.selectAll") }}
            </CommandItem>
            <CommandItem
              v-for="option in options"
              :key="option.value"
              :value="option"
              class="data-highlighted:bg-muted data-highlighted:text-foreground data-highlighted:**:[svg]:text-foreground"
              @select="
                () => {
                  const isSelected = selectedValues.has(option.value)
                  if (isSelected) {
                    selectedValues.delete(option.value)
                  } else {
                    selectedValues.add(option.value)
                  }
                  const filterValues = Array.from(selectedValues)
                  column?.setFilterValue(
                    filterValues.length ? filterValues : undefined
                  )
                }
              "
            >
              <DataTableCheckbox
                :model-value="selectedValues.has(option.value)"
                class="[&_svg]:text-primary-foreground!"
              />
              <Component :is="option.icon" v-if="option.icon" />
              {{ option.label }}
              <CommandShortcut>
                <KbdGroup>
                  <Kbd v-if="facets?.get(option.value)">
                    {{ facets.get(option.value) }}
                  </Kbd>
                </KbdGroup>
              </CommandShortcut>
            </CommandItem>
          </CommandGroup>
          <template v-if="selectedValues.size > 0">
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                :value="{ label: t('components.dataTable.clearFilters') }"
                class="data-highlighted:bg-muted data-highlighted:text-foreground data-highlighted:**:[svg]:text-foreground"
                @select="column?.setFilterValue(undefined)"
              >
                {{ t("components.dataTable.clearFilters") }}
              </CommandItem>
            </CommandGroup>
          </template>
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>
</template>
