import DataTableCheckbox from "@/components/table/DataTableCheckbox.vue"
import DataTableColumnHeader from "@/components/table/DataTableColumnHeader.vue"
import DataTableRowActions from "@/components/table/DataTableRowActions.vue"
import type { AppTableFeatures } from "@/components/table/features"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { labels, priorities, statuses } from "@/data/constants"
import type { Task } from "@/data/schema"
import { i18n } from "@/modules/i18n"
import type { Column, ColumnDef, RowData } from "@tanstack/vue-table"

const toUnknownColumn = (column: Column<AppTableFeatures, Task, unknown>) =>
  column as unknown as Column<AppTableFeatures, RowData, unknown>

export const columns: ColumnDef<AppTableFeatures, Task>[] = [
  {
    id: "select",
    header: ({ table }) =>
      h(DataTableCheckbox, {
        modelValue:
          table.getIsAllPageRowsSelected() ||
          (table.getIsSomePageRowsSelected() && "indeterminate"),
        "onUpdate:modelValue": (value: unknown) =>
          table.toggleAllPageRowsSelected(!!value),
        ariaLabel: i18n.global.t("components.dataTable.selectAll"),
      }),
    cell: ({ row }) =>
      h(Checkbox, {
        modelValue: row.getIsSelected(),
        "onUpdate:modelValue": (value: unknown) => row.toggleSelected(!!value),
        ariaLabel: i18n.global.t("components.dataTable.selectRow"),
      }),
    enablePinning: true,
    enableSorting: false,
    enableGrouping: false,
    enableHiding: false,
  },
  {
    accessorKey: "id",
    header: ({ column }) =>
      h(DataTableColumnHeader, {
        column: toUnknownColumn(column),
        title: "Task",
      }),
    cell: ({ row }) => h("div", { class: "" }, row.getValue("id")),
    enablePinning: false,
    enableSorting: true,
    enableGrouping: false,
    enableHiding: false,
  },
  {
    accessorKey: "title",
    header: ({ column }) =>
      h(DataTableColumnHeader, {
        column: toUnknownColumn(column),
        title: "Title",
      }),
    cell: ({ row }) => {
      const label = labels.find((label) => label.value === row.original.label)
      if (!label) return null
      if (!row.getValue("title")) return null
      return h("div", { class: "flex items-center justify-between gap-2" }, [
        h("span", { class: "truncate font-medium" }, row.getValue("title")),
        label ? h(Badge, { variant: "outline" }, () => label.label) : null,
      ])
    },
    enablePinning: false,
    enableSorting: true,
    enableGrouping: false,
    enableHiding: true,
  },
  {
    accessorKey: "status",
    header: ({ column }) =>
      h(DataTableColumnHeader, {
        column: toUnknownColumn(column),
        title: "Status",
      }),
    cell: ({ row }) => {
      const status = statuses.find(
        (status) => status.value === row.getValue("status")
      )
      if (!status) return null
      return h("div", { class: "flex gap-2  items-center" }, [
        status.icon && h(status.icon, { class: "text-muted-foreground" }),
        h("span", status.label),
      ])
    },
    filterFn: (row, id, value) => {
      return value.includes(row.getValue(id))
    },
    meta: {
      filterTitle: "Status",
      filterOptions: statuses,
    },
    enablePinning: false,
    enableSorting: true,
    enableGrouping: true,
    enableHiding: true,
  },
  {
    accessorKey: "priority",
    header: ({ column }) =>
      h(DataTableColumnHeader, {
        column: toUnknownColumn(column),
        title: "Priority",
      }),
    cell: ({ row }) => {
      const priority = priorities.find(
        (priority) => priority.value === row.getValue("priority")
      )
      if (!priority) return null
      return h("div", { class: "flex gap-2 items-center " }, [
        priority.icon && h(priority.icon, { class: "text-muted-foreground" }),
        h("span", {}, priority.label),
      ])
    },
    filterFn: (row, id, value) => {
      return value.includes(row.getValue(id))
    },
    meta: {
      filterTitle: "Priority",
      filterOptions: priorities,
    },
    enablePinning: false,
    enableSorting: true,
    enableGrouping: true,
    enableHiding: true,
  },
  {
    id: "actions",
    cell: ({ row }) =>
      h(DataTableRowActions, {
        row,
        // v9 instance methods live on the prototype — a bare method reference
        // loses its `this`, so hand over a bound closure instead.
        onExpand: () => row.toggleExpanded(),
      }),
    enablePinning: true,
    enableSorting: false,
    enableGrouping: false,
    enableHiding: false,
  },
]
