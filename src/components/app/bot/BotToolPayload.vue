<script setup lang="ts">
/**
 * A tool's raw input or output, shown by shape rather than as one JSON dump.
 * Used by BotChatToolCall's generic fallback (team custom tools and any tool
 * without a dedicated card).
 *
 * - Short scalars (≤ 120 chars, one line) → a label/value list.
 * - Long or multi-line text → markdown under its label.
 * - A list of records → a table (scalar columns only, up to 6).
 * - A list of scalars → one comma-joined value.
 * - Anything deeper → a highlighted JSON block, as before.
 *
 * `ok` is dropped: the tool row's status icon already says whether it worked.
 */
const props = defineProps<{ value: unknown }>()

type Scalar = string | number | boolean | null
type Block =
  | { kind: "fields"; rows: { label: string; value: string }[] }
  | { kind: "text"; label?: string; text: string }
  | { kind: "table"; label?: string; columns: string[]; rows: Scalar[][] }
  | { kind: "json"; label?: string; text: string }

const MAX_INLINE = 120
const MAX_COLUMNS = 6
const MAX_TABLE_ROWS = 50

const { t } = useI18n()

const isScalar = (v: unknown): v is Scalar =>
  v === null || ["string", "number", "boolean"].includes(typeof v)
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)

// "maxResults" / "max_results" → "Max results"
const humanize = (key: string): string => {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const show = (v: Scalar): string =>
  v === null
    ? "—"
    : typeof v === "boolean"
      ? v
        ? t("ai.toolCall.payload.yes")
        : t("ai.toolCall.payload.no")
      : String(v)

// Fence one backtick longer than any run in the body, so a payload that
// contains ``` can't close the block early and leak into markdown.
const jsonFence = (value: unknown): string => {
  let text: string
  try {
    text = JSON.stringify(value, null, 2)
  } catch {
    text = String(value)
  }
  const longest =
    text.match(/`+/g)?.reduce((max, run) => Math.max(max, run.length), 0) ?? 0
  const fence = "`".repeat(Math.max(3, longest + 1))
  return `${fence}json\n${text}\n${fence}`
}

// A list of records with scalar values → table columns, else null.
const asTable = (
  list: unknown[]
): { columns: string[]; rows: Scalar[][] } | null => {
  if (!list.length || !list.every(isRecord)) return null
  const columns = [...new Set(list.flatMap((r) => Object.keys(r)))]
  if (columns.length > MAX_COLUMNS) return null
  if (
    !list.every((r) =>
      columns.every((c) => r[c] === undefined || isScalar(r[c]))
    )
  )
    return null
  return {
    columns,
    rows: list
      .slice(0, MAX_TABLE_ROWS)
      .map((r) => columns.map((c) => (r[c] ?? null) as Scalar)),
  }
}

// One value under an optional label → blocks (scalars are handled by caller).
const blocksFor = (value: unknown, label?: string): Block[] => {
  if (typeof value === "string") return [{ kind: "text", label, text: value }]
  if (Array.isArray(value)) {
    if (value.every((v) => isScalar(v)))
      return [
        {
          kind: "fields",
          rows: [
            {
              label: label ?? "",
              value: value.map((v) => show(v as Scalar)).join(", "),
            },
          ],
        },
      ]
    const table = asTable(value)
    if (table)
      return [
        {
          kind: "table",
          label,
          columns: table.columns.map(humanize),
          rows: table.rows,
        },
      ]
  }
  return [{ kind: "json", label, text: jsonFence(value) }]
}

const blocks = computed<Block[]>(() => {
  const value = props.value
  if (value === undefined) return []
  if (isScalar(value))
    return typeof value === "string"
      ? [{ kind: "text", text: value }]
      : [{ kind: "fields", rows: [{ label: "", value: show(value) }] }]
  if (!isRecord(value)) return blocksFor(value)

  const out: Block[] = []
  const fields: { label: string; value: string }[] = []
  for (const [key, v] of Object.entries(value)) {
    if (key === "ok" || v === undefined) continue
    if (
      isScalar(v) &&
      !(typeof v === "string" && (v.length > MAX_INLINE || v.includes("\n")))
    ) {
      fields.push({ label: humanize(key), value: show(v) })
    } else if (Array.isArray(v) && v.every((x) => isScalar(x))) {
      // Short value lists (tags, ids) read as one field; [] shows "—".
      fields.push({
        label: humanize(key),
        value: v.length ? v.map((x) => show(x as Scalar)).join(", ") : "—",
      })
    } else {
      out.push(...blocksFor(v, humanize(key)))
    }
  }
  return fields.length ? [{ kind: "fields", rows: fields }, ...out] : out
})
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <span v-if="!blocks.length" class="text-muted-foreground text-sm">—</span>
    <template v-for="(block, index) in blocks" :key="index">
      <dl
        v-if="block.kind === 'fields'"
        class="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm"
      >
        <template v-for="row in block.rows" :key="row.label">
          <dt class="text-muted-foreground">{{ row.label }}</dt>
          <dd class="text-foreground wrap-break-word">{{ row.value }}</dd>
        </template>
      </dl>
      <div v-else class="flex min-w-0 flex-col gap-1">
        <span v-if="block.label" class="text-muted-foreground text-sm">
          {{ block.label }}
        </span>
        <AppMarkdown
          v-if="block.kind === 'text'"
          surface="chat"
          :content="block.text"
        />
        <AppMarkdown
          v-else-if="block.kind === 'json'"
          surface="chat"
          :content="block.text"
        />
        <Table v-else-if="block.kind === 'table'">
          <TableHeader>
            <TableRow>
              <TableHead v-for="column in block.columns" :key="column">
                {{ column }}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="(row, rowIndex) in block.rows" :key="rowIndex">
              <TableCell
                v-for="(cell, cellIndex) in row"
                :key="cellIndex"
                class="max-w-64 truncate"
                :title="show(cell)"
              >
                {{ show(cell) }}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </template>
  </div>
</template>
