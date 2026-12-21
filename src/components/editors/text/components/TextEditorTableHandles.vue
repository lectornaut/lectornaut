<script lang="ts" setup>
import {
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconGripHorizontal,
  IconGripVertical,
  IconTrash2,
} from "@/data/icons"
import type { Editor } from "@tiptap/core"
import { CellSelection, cellAround } from "@tiptap/pm/tables"

/**
 * Hover handles for the cell under the pointer: one on the top edge of its
 * column, one on the left edge of its row. Opening a handle's menu selects
 * that column/row (so the table shows what the action hits), and every action
 * runs on that selection. One pair for the editor, moved cell to cell.
 */
const props = defineProps<{ editor: Editor }>()

const { t } = useI18n()

const cell = shallowRef<HTMLTableCellElement | null>(null)
const openMenu = ref<"column" | "row" | null>(null)
/** Bumped on scroll/resize so the handles re-read the cell's rect. */
const layoutTick = ref(0)

const handlesEl = useTemplateRef<HTMLElement>("handles")

const position = computed(() => {
  void layoutTick.value
  const el = cell.value
  const table = el?.closest("table")
  if (!el?.isConnected || !table) return null
  const cellRect = el.getBoundingClientRect()
  const tableRect = table.getBoundingClientRect()
  return {
    column: {
      left: `${cellRect.left + cellRect.width / 2}px`,
      top: `${tableRect.top}px`,
    },
    row: {
      left: `${tableRect.left}px`,
      top: `${cellRect.top + cellRect.height / 2}px`,
    },
  }
})

const onPointerMove = (event: PointerEvent) => {
  if (openMenu.value || !props.editor.isEditable) return
  const target = event.target as Element | null
  const hovered = target?.closest?.("td, th") as HTMLTableCellElement | null
  if (hovered && props.editor.view.dom.contains(hovered)) cell.value = hovered
  else if (!target?.closest?.("table")) cell.value = null
}

const onPointerLeave = (event: PointerEvent) => {
  if (openMenu.value) return
  // Moving onto a handle (teleported outside the editor) keeps them.
  const next = event.relatedTarget as Node | null
  if (next && handlesEl.value?.contains(next)) return
  cell.value = null
}

useEventListener(() => props.editor.view.dom, "pointermove", onPointerMove)
useEventListener(() => props.editor.view.dom, "pointerleave", onPointerLeave)
useEventListener(
  window,
  ["scroll", "resize"],
  () => {
    layoutTick.value++
  },
  { capture: true, passive: true }
)
// Typing changes the table under the handles; hide until the pointer moves.
useEventListener(
  () => props.editor.view.dom,
  "keydown",
  () => {
    if (!openMenu.value) cell.value = null
  }
)

/** Select the hovered cell's column or row, the target of every action. */
const selectLine = (kind: "column" | "row") => {
  const el = cell.value
  if (!el?.isConnected) return false
  const { view } = props.editor
  const $cell = cellAround(view.state.doc.resolve(view.posAtDOM(el, 0)))
  if (!$cell) return false
  const selection =
    kind === "column"
      ? CellSelection.colSelection($cell)
      : CellSelection.rowSelection($cell)
  view.dispatch(view.state.tr.setSelection(selection))
  return true
}

const onMenuOpen = (kind: "column" | "row", open: boolean) => {
  if (open && !selectLine(kind)) return
  openMenu.value = open ? kind : null
}

type TableCommand =
  | "addColumnBefore"
  | "addColumnAfter"
  | "deleteColumn"
  | "addRowBefore"
  | "addRowAfter"
  | "deleteRow"

const run = (command: TableCommand) => {
  props.editor.chain().focus()[command]().run()
  // The table re-renders: drop the stale cell until the pointer moves. That
  // unmounts the menu before it reports closing, so clear the open state too.
  openMenu.value = null
  cell.value = null
}

const columnActions = [
  {
    command: "addColumnBefore",
    icon: IconArrowLeft,
    labelKey: "components.textEditor.tableAddColumnLeft",
  },
  {
    command: "addColumnAfter",
    icon: IconArrowRight,
    labelKey: "components.textEditor.tableAddColumnRight",
  },
] as const

const rowActions = [
  {
    command: "addRowBefore",
    icon: IconArrowUp,
    labelKey: "components.textEditor.tableAddRowAbove",
  },
  {
    command: "addRowAfter",
    icon: IconArrowDown,
    labelKey: "components.textEditor.tableAddRowBelow",
  },
] as const
</script>

<template>
  <Teleport to="body">
    <div v-if="position" ref="handles" @pointerleave="onPointerLeave">
      <DropdownMenu @update:open="onMenuOpen('column', $event)">
        <DropdownMenuTrigger as-child>
          <button
            type="button"
            class="table-handle fixed z-30 h-3.5 w-6 -translate-x-1/2 -translate-y-1/2"
            :style="position.column"
            :data-state-open="openMenu === 'column' || undefined"
            :aria-label="t('components.textEditor.tableColumnActions')"
            :title="t('components.textEditor.tableColumnActions')"
          >
            <IconGripHorizontal class="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="center">
          <DropdownMenuItem
            v-for="action in columnActions"
            :key="action.command"
            @select="run(action.command)"
          >
            <component :is="action.icon" />
            {{ t(action.labelKey) }}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" @select="run('deleteColumn')">
            <IconTrash2 />
            {{ t("components.textEditor.tableDeleteColumn") }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu @update:open="onMenuOpen('row', $event)">
        <DropdownMenuTrigger as-child>
          <button
            type="button"
            class="table-handle fixed z-30 h-6 w-3.5 -translate-x-1/2 -translate-y-1/2"
            :style="position.row"
            :data-state-open="openMenu === 'row' || undefined"
            :aria-label="t('components.textEditor.tableRowActions')"
            :title="t('components.textEditor.tableRowActions')"
          >
            <IconGripVertical class="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="left" align="center">
          <DropdownMenuItem
            v-for="action in rowActions"
            :key="action.command"
            @select="run(action.command)"
          >
            <component :is="action.icon" />
            {{ t(action.labelKey) }}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" @select="run('deleteRow')">
            <IconTrash2 />
            {{ t("components.textEditor.tableDeleteRow") }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </Teleport>
</template>

<style scoped>
/* A small grip sitting on the table's edge: the popover surface with a
   hairline, so it reads on both the header fill and plain cells. */
.table-handle {
  align-items: center;
  background: var(--popover);
  border-radius: 0.375rem;
  box-shadow: 0 0 0 1px var(--border);
  color: var(--muted-foreground);
  cursor: pointer;
  display: flex;
  justify-content: center;
  transition:
    background-color 120ms cubic-bezier(0.23, 1, 0.32, 1),
    color 120ms cubic-bezier(0.23, 1, 0.32, 1);
}

.table-handle:hover,
.table-handle[data-state-open] {
  background: var(--accent);
  color: var(--foreground);
}

.table-handle:focus-visible {
  box-shadow:
    0 0 0 1px var(--border),
    0 0 0 3px color-mix(in oklab, var(--ring) 50%, transparent);
  outline: none;
}
</style>
