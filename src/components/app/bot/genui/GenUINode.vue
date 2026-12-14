<script setup lang="ts">
/**
 * One node of a generative-UI tree (shared/genui.ts) → one vendored shadcn
 * primitive. Recursive for layout nodes. Inputs read and write the surface's
 * local state through `GenUIContextKey`; an input with `onChange` fires its
 * action on every committed change (text fields: on `change`, not per key).
 * Everything here is plain text interpolation — never `v-html`.
 */
import type { ChartConfig } from "@/components/ui/chart"
import {
  ChartContainer,
  ChartCrosshair,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  componentToString,
} from "@/components/ui/chart"
import {
  IconCalendar,
  IconCheck,
  IconClock,
  IconInfo,
  IconMapPin,
  IconTrendDown,
  IconTrendUp,
  IconTriangleAlert,
} from "@/data/icons"
import { openExternalUrl } from "@/helpers/openExternalUrl"
import type {
  GenUIIconName,
  GenUINode,
  GenUIValue,
} from "@lectornaut/shared/genui"
import { parseDate, type DateValue } from "@internationalized/date"
import {
  VisArea,
  VisAxis,
  VisGroupedBar,
  VisLine,
  VisScatter,
  VisXYContainer,
} from "@unovis/vue"
import { cn } from "cn"
import { computed, inject, ref, type Component } from "vue"
import { GenUIContextKey } from "./genUIContext"

const props = defineProps<{ node: GenUINode }>()
const ctx = inject(GenUIContextKey)!
const { locale, t } = useI18n()

// Model numbers arrive raw (1234567.891): group them in the app's locale.
const formatNumber = (v: unknown) =>
  typeof v === "number"
    ? new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }).format(
        v
      )
    : (v ?? "")
const formatCompact = (v: number) =>
  new Intl.NumberFormat(locale.value, { notation: "compact" }).format(v)

const imageFailed = ref(false)

const ICONS: Record<GenUIIconName, Component> = {
  "trend-up": IconTrendUp,
  "trend-down": IconTrendDown,
  check: IconCheck,
  warning: IconTriangleAlert,
  info: IconInfo,
  calendar: IconCalendar,
  clock: IconClock,
  "map-pin": IconMapPin,
}

// ── Field binding ───────────────────────────────────────────────────────────

const fieldName = computed(() =>
  "name" in props.node && props.node.type !== "icon" ? props.node.name : null
)
const fieldId = computed(() =>
  fieldName.value ? `${ctx.idPrefix}-${fieldName.value}` : undefined
)
const value = computed(() =>
  fieldName.value ? ctx.state[fieldName.value] : undefined
)
const isInvalid = computed(() =>
  fieldName.value ? ctx.invalid[fieldName.value] === true : false
)
const requiredErrors = computed(() =>
  isInvalid.value ? [t("ai.genui.required")] : undefined
)
// Enter submits; a field with its own onChange already round-trips on Enter.
const onEnter = (e: KeyboardEvent) => {
  if (e.isComposing || !fieldName.value) return
  if ("onChange" in props.node && props.node.onChange) return
  ctx.submitFrom(fieldName.value)
}

/** Write the field; fire its `onChange` action unless told it's a draft. */
const commit = (next: GenUIValue, fire = true) => {
  if (!fieldName.value) return
  ctx.state[fieldName.value] = next
  delete ctx.invalid[fieldName.value]
  if (fire && "onChange" in props.node && props.node.onChange)
    ctx.fire(props.node.onChange)
}

const toDate = (v: unknown): DateValue | undefined => {
  if (typeof v !== "string") return undefined
  try {
    return parseDate(v)
  } catch {
    return undefined
  }
}
const minDate = computed(() =>
  "min" in props.node && typeof props.node.min === "string"
    ? toDate(props.node.min)
    : undefined
)
const maxDate = computed(() =>
  "max" in props.node && typeof props.node.max === "string"
    ? toDate(props.node.max)
    : undefined
)
const dateValue = computed(() => toDate(value.value))
const onDate = (d: DateValue | undefined) => commit(d ? d.toString() : null)

const rangeValue = computed(() => {
  const v = value.value
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined
  return { start: toDate(v.start), end: toDate(v.end) }
})
const onRange = (r: {
  start?: DateValue | undefined
  end?: DateValue | undefined
}) => {
  // Only a complete range is worth a round trip.
  if (r.start && r.end)
    commit({ start: r.start.toString(), end: r.end.toString() })
}

const stringValue = computed(() =>
  typeof value.value === "string" ? value.value : undefined
)
const sliderValue = computed(() => [
  typeof value.value === "number"
    ? value.value
    : props.node.type === "slider"
      ? props.node.min
      : 0,
])
const toggleValue = computed(() =>
  props.node.type === "toggle-group" && props.node.multiple
    ? Array.isArray(value.value)
      ? value.value
      : []
    : stringValue.value
)

// ── Chart ───────────────────────────────────────────────────────────────────

// The theme's chart-1..5 are ONE hue stepped in lightness, so adjacent tokens
// barely differ. Hand series out spread across the ramp (two series → 1 and 3,
// same pair Settings→Usage uses) so neighbours stay distinguishable.
const CHART_TOKEN_ORDER = [1, 3, 5, 2, 4] as const

const chart = computed(() => {
  if (props.node.type !== "chart") return null
  const node = props.node
  const config: ChartConfig = Object.fromEntries(
    node.series.map((s, i) => [
      s.key,
      {
        label: s.label,
        color: `var(--color-chart-${CHART_TOKEN_ORDER[i % CHART_TOKEN_ORDER.length]})`,
      },
    ])
  )
  type Row = Record<string, string | number | null>
  // A missing point is a gap in the line, never a fake drop to zero.
  const ys = node.series.map((s) => (d: Row) => {
    const v = d[s.key]
    if (v === null || v === "") return undefined
    const n = typeof v === "number" ? v : Number(v)
    return Number.isFinite(n) ? n : undefined
  })
  return {
    config,
    data: node.data.map((d, i) => ({ ...d, __i: i })),
    x: (d: Row & { __i: number }) => d.__i,
    ys,
    colors: node.series.map((s) => config[s.key]!.color as string),
    tick: (i: number) => String(node.data[i]?.[node.xKey] ?? ""),
  }
})

// componentToString calls useId(), so it must run in setup, not in a computed.
// ponytail: config captured once — a node's type/series don't change after
// mount (the spec arrives whole); rebuild here if specs ever stream partially.
const chartTooltip =
  chart.value &&
  componentToString(chart.value.config, ChartTooltipContent, {
    labelFormatter: (x) => chart.value?.tick(Number(x)) ?? "",
    // Rows are justify-between with no gap: a long value touches its label.
    class: "[&_.justify-between]:gap-4",
  })

const gapClass = { sm: "gap-2", md: "gap-4", lg: "gap-6" } as const
const alignClass = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  between: "items-center justify-between",
} as const
const gridClass = {
  1: "grid-cols-1",
  // Container (not viewport) breakpoints: the chat can be a narrow pop-out
  // or sidebar on a wide screen. `@container` sits on GenUISurface.
  2: "grid-cols-1 @sm:grid-cols-2",
  3: "grid-cols-1 @md:grid-cols-3",
  4: "grid-cols-2 @lg:grid-cols-4",
} as const
const textClass = {
  body: "text-sm",
  muted: "text-muted-foreground text-sm",
  small: "text-muted-foreground text-xs",
  lead: "text-base",
} as const
</script>

<template>
  <!-- ── Layout ── -->
  <div
    v-if="node.type === 'stack'"
    :class="
      cn(
        'flex min-w-0',
        node.direction === 'row' ? 'flex-row flex-wrap' : 'flex-col',
        gapClass[node.gap ?? 'md'],
        node.align && alignClass[node.align]
      )
    "
  >
    <GenUINode v-for="(child, i) in node.children" :key="i" :node="child" />
  </div>
  <div
    v-else-if="node.type === 'grid'"
    :class="cn('grid gap-4', gridClass[node.columns ?? 2])"
  >
    <GenUINode v-for="(child, i) in node.children" :key="i" :node="child" />
  </div>
  <Card v-else-if="node.type === 'card'" class="w-full shadow-none">
    <CardHeader v-if="node.title || node.description">
      <CardTitle v-if="node.title">{{ node.title }}</CardTitle>
      <CardDescription v-if="node.description">
        {{ node.description }}
      </CardDescription>
    </CardHeader>
    <CardContent v-if="node.children?.length" class="flex flex-col gap-4">
      <GenUINode v-for="(child, i) in node.children" :key="i" :node="child" />
    </CardContent>
    <CardFooter v-if="node.footer?.length" class="flex flex-wrap gap-2">
      <GenUINode v-for="(child, i) in node.footer" :key="i" :node="child" />
    </CardFooter>
  </Card>
  <Tabs
    v-else-if="node.type === 'tabs'"
    :default-value="node.tabs[0]?.value"
    class="w-full"
  >
    <TabsList class="max-w-full overflow-x-auto">
      <TabsTrigger v-for="tab in node.tabs" :key="tab.value" :value="tab.value">
        {{ tab.label }}
      </TabsTrigger>
    </TabsList>
    <TabsContent
      v-for="tab in node.tabs"
      :key="tab.value"
      :value="tab.value"
      class="flex flex-col gap-4 pt-2"
    >
      <GenUINode v-for="(child, i) in tab.children" :key="i" :node="child" />
    </TabsContent>
  </Tabs>
  <Separator v-else-if="node.type === 'separator'" />

  <!-- ── Display ── -->
  <p
    v-else-if="node.type === 'text'"
    :class="textClass[node.variant ?? 'body']"
  >
    {{ node.text }}
  </p>
  <component
    :is="`h${node.level ?? 3}`"
    v-else-if="node.type === 'heading'"
    :class="
      cn(
        'text-foreground font-semibold text-balance',
        (node.level ?? 3) === 2 ? 'text-lg' : 'text-base',
        node.level === 4 && 'text-sm'
      )
    "
  >
    {{ node.text }}
  </component>
  <div v-else-if="node.type === 'stat'" class="flex min-w-0 flex-col gap-1">
    <span class="text-muted-foreground text-xs">{{ node.label }}</span>
    <span class="flex items-baseline gap-1">
      <span
        class="text-foreground text-2xl leading-none font-semibold tabular-nums"
      >
        {{ formatNumber(node.value) }}
      </span>
      <span v-if="node.unit" class="text-muted-foreground text-sm">
        {{ node.unit }}
      </span>
    </span>
    <span
      v-if="node.delta"
      class="text-muted-foreground flex items-center gap-1 text-xs tabular-nums"
    >
      <IconTrendUp v-if="node.trend === 'up'" class="size-3.5" />
      <IconTrendDown v-else-if="node.trend === 'down'" class="size-3.5" />
      {{ node.delta }}
    </span>
  </div>
  <Badge
    v-else-if="node.type === 'badge'"
    :variant="node.variant ?? 'secondary'"
  >
    {{ node.text }}
  </Badge>
  <img
    v-else-if="node.type === 'image' && !imageFailed"
    :src="node.src"
    :alt="node.alt"
    referrerpolicy="no-referrer"
    loading="lazy"
    class="rounded-item w-full object-cover"
    :style="{ aspectRatio: node.aspectRatio ?? 16 / 9 }"
    @error="imageFailed = true"
  />
  <a
    v-else-if="node.type === 'link'"
    :href="node.href"
    class="text-foreground text-sm underline decoration-current/30 underline-offset-4 hover:decoration-current"
    @click.prevent="openExternalUrl(node.href)"
  >
    {{ node.text }}
  </a>
  <span
    v-else-if="node.type === 'icon'"
    class="text-muted-foreground inline-flex items-center gap-1.5 text-sm"
  >
    <component
      :is="ICONS[node.name]"
      class="size-5"
      :role="node.label ? 'img' : undefined"
      :aria-label="node.label"
      :aria-hidden="node.label ? undefined : 'true'"
    />
    <span v-if="node.label">{{ node.label }}</span>
  </span>
  <div v-else-if="node.type === 'progress'" class="flex flex-col gap-1.5">
    <span
      class="text-muted-foreground flex justify-between gap-2 text-xs tabular-nums"
    >
      <span>{{ node.label }}</span>
      <span>{{ formatNumber(Math.round(node.value)) }}%</span>
    </span>
    <Progress :model-value="node.value" :aria-label="node.label" />
  </div>
  <Alert v-else-if="node.type === 'alert'" :variant="node.variant">
    <AlertTitle>{{ node.title }}</AlertTitle>
    <AlertDescription v-if="node.description">
      {{ node.description }}
    </AlertDescription>
  </Alert>
  <ItemGroup v-else-if="node.type === 'list'">
    <Item
      v-for="(item, i) in node.items"
      :key="i"
      size="sm"
      :as="item.href ? 'a' : 'div'"
      :href="item.href"
      :class="
        // Linked rows need padding for their hover fill; keep every row on
        // the same inset so a mixed list stays aligned.
        cn(
          node.items.some((it) => it.href) ? undefined : 'px-0',
          item.href && 'cursor-pointer'
        )
      "
      @click="
        item.href && ($event.preventDefault(), openExternalUrl(item.href))
      "
    >
      <ItemContent>
        <ItemTitle>{{ item.title }}</ItemTitle>
        <ItemDescription v-if="item.description">
          {{ item.description }}
        </ItemDescription>
      </ItemContent>
      <ItemActions v-if="item.meta" class="text-muted-foreground text-sm">
        {{ item.meta }}
      </ItemActions>
    </Item>
  </ItemGroup>
  <Table v-else-if="node.type === 'table'">
    <TableHeader>
      <TableRow>
        <TableHead
          v-for="col in node.columns"
          :key="col.key"
          :class="col.align === 'end' && 'text-end'"
        >
          {{ col.label }}
        </TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow v-for="(row, r) in node.rows" :key="r">
        <TableCell
          v-for="col in node.columns"
          :key="col.key"
          :class="col.align === 'end' && 'text-end tabular-nums'"
        >
          {{ formatNumber(row[col.key]) }}
        </TableCell>
      </TableRow>
    </TableBody>
  </Table>
  <ChartContainer
    v-else-if="node.type === 'chart' && chart"
    :config="chart.config"
    class="h-48 w-full"
  >
    <VisXYContainer :data="chart.data">
      <template v-if="node.kind === 'bar'">
        <VisGroupedBar
          :x="chart.x"
          :y="chart.ys"
          :color="chart.colors"
          :rounded-corners="4"
        />
      </template>
      <template v-else>
        <template v-for="(y, i) in chart.ys" :key="i">
          <VisArea
            v-if="node.kind === 'area'"
            :x="chart.x"
            :y="y"
            :color="chart.colors[i]"
            :opacity="0.25"
          />
          <!-- A missing point is bridged with a dashed segment, not dropped. -->
          <VisLine
            :x="chart.x"
            :y="y"
            :color="chart.colors[i]"
            :interpolate-missing-data="true"
          />
          <!-- One point draws no line: mark it so the series is visible. -->
          <VisScatter
            v-if="chart.data.length === 1"
            :x="chart.x"
            :y="y"
            :color="chart.colors[i]"
            :size="8"
          />
        </template>
      </template>
      <VisAxis
        type="x"
        :x="chart.x"
        :tick-line="false"
        :domain-line="false"
        :grid-line="false"
        :tick-format="chart.tick"
        :num-ticks="Math.min(chart.data.length, 6)"
      />
      <VisAxis
        type="y"
        :tick-line="false"
        :domain-line="false"
        :tick-format="formatCompact"
      />
      <ChartTooltip />
      <ChartCrosshair
        :template="chartTooltip"
        :x="chart.x"
        :y="chart.ys"
        :color="chart.colors"
      />
    </VisXYContainer>
    <ChartLegendContent v-if="node.series.length > 1" />
  </ChartContainer>

  <!-- ── Inputs ──
       Compose ui/* exactly as the app's own screens do (Field + FieldLabel,
       SelectContent > SelectGroup > SelectItem, Calendar's default heading,
       not the vendored month-and-year caption no screen uses). The model only
       picks node types; every visual decision lives here. -->
  <Field
    v-else-if="node.type === 'calendar'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label" :for="fieldId">{{ node.label }}</FieldLabel>
    <Calendar
      :id="fieldId"
      :model-value="dateValue"
      :default-placeholder="dateValue"
      :min-value="minDate"
      :max-value="maxDate"
      :disabled="ctx.disabled.value"
      class="w-fit p-0"
      @update:model-value="onDate"
    />
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>
  <Field
    v-else-if="node.type === 'range-calendar'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label" :for="fieldId">{{ node.label }}</FieldLabel>
    <RangeCalendar
      :id="fieldId"
      :model-value="rangeValue"
      :min-value="minDate"
      :max-value="maxDate"
      :disabled="ctx.disabled.value"
      class="w-fit p-0"
      @update:model-value="onRange"
    />
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>
  <Field
    v-else-if="node.type === 'select'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label" :for="fieldId">{{ node.label }}</FieldLabel>
    <Select
      :model-value="stringValue"
      :disabled="ctx.disabled.value"
      @update:model-value="(v) => commit(v == null ? null : String(v))"
    >
      <SelectTrigger :id="fieldId" class="w-full">
        <SelectValue :placeholder="node.placeholder" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem v-for="o in node.options" :key="o.value" :value="o.value">
            {{ o.label }}
          </SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>
  <Field
    v-else-if="node.type === 'radio-group'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label">{{ node.label }}</FieldLabel>
    <RadioGroup
      :model-value="stringValue"
      :disabled="ctx.disabled.value"
      @update:model-value="(v) => commit(String(v))"
    >
      <Field v-for="o in node.options" :key="o.value" orientation="horizontal">
        <RadioGroupItem :id="`${fieldId}-${o.value}`" :value="o.value" />
        <FieldLabel :for="`${fieldId}-${o.value}`" class="font-normal">
          {{ o.label }}
        </FieldLabel>
      </Field>
    </RadioGroup>
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>
  <Field
    v-else-if="node.type === 'toggle-group'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label">{{ node.label }}</FieldLabel>
    <ToggleGroup
      :type="node.multiple ? 'multiple' : 'single'"
      :model-value="toggleValue"
      :disabled="ctx.disabled.value"
      variant="outline"
      class="w-fit"
      @update:model-value="
        (v) =>
          commit(
            Array.isArray(v) ? v.map(String) : v == null ? null : String(v)
          )
      "
    >
      <ToggleGroupItem
        v-for="o in node.options"
        :key="o.value"
        :value="o.value"
      >
        {{ o.label }}
      </ToggleGroupItem>
    </ToggleGroup>
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>
  <Field
    v-else-if="node.type === 'checkbox' || node.type === 'switch'"
    :data-invalid="isInvalid || undefined"
    orientation="horizontal"
  >
    <Checkbox
      v-if="node.type === 'checkbox'"
      :id="fieldId"
      :model-value="value === true"
      :disabled="ctx.disabled.value"
      @update:model-value="(v) => commit(v === true)"
    />
    <Switch
      v-else
      :id="fieldId"
      :model-value="value === true"
      :disabled="ctx.disabled.value"
      @update:model-value="(v) => commit(v === true)"
    />
    <FieldContent>
      <FieldLabel :for="fieldId" class="font-normal">
        {{ node.label }}
      </FieldLabel>
      <FieldDescription v-if="node.description">
        {{ node.description }}
      </FieldDescription>
      <FieldError :errors="requiredErrors" />
    </FieldContent>
  </Field>
  <Field
    v-else-if="node.type === 'slider'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label" :for="fieldId" class="justify-between">
      {{ node.label }}
      <span class="text-muted-foreground tabular-nums">
        {{ sliderValue[0] }}
      </span>
    </FieldLabel>
    <Slider
      :id="fieldId"
      :model-value="sliderValue"
      :min="node.min"
      :max="node.max"
      :step="node.step ?? 1"
      :disabled="ctx.disabled.value"
      @update:model-value="(v) => v && commit(v[0] ?? sliderValue[0], false)"
      @value-commit="(v) => commit(v[0] ?? sliderValue[0])"
    />
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>
  <Field
    v-else-if="node.type === 'input' || node.type === 'textarea'"
    :data-invalid="isInvalid || undefined"
  >
    <FieldLabel v-if="node.label" :for="fieldId">{{ node.label }}</FieldLabel>
    <Input
      v-if="node.type === 'input'"
      :id="fieldId"
      :type="node.inputType ?? 'text'"
      :placeholder="node.placeholder"
      :model-value="value == null ? '' : String(value)"
      :disabled="ctx.disabled.value"
      @update:model-value="
        (v) =>
          commit(
            node.type === 'input' && node.inputType === 'number'
              ? v === '' || !Number.isFinite(Number(v))
                ? null
                : Number(v)
              : String(v),
            false
          )
      "
      @change="node.onChange && ctx.fire(node.onChange)"
      @keydown.enter="onEnter"
    />
    <Textarea
      v-else
      :id="fieldId"
      :placeholder="node.placeholder"
      :model-value="stringValue ?? ''"
      :disabled="ctx.disabled.value"
      @update:model-value="(v) => commit(String(v), false)"
      @change="node.onChange && ctx.fire(node.onChange)"
    />
    <FieldDescription v-if="node.description">
      {{ node.description }}
    </FieldDescription>
    <FieldError :errors="requiredErrors" />
  </Field>

  <!-- ── Action ── -->
  <Button
    v-else-if="node.type === 'button'"
    :variant="node.variant ?? 'default'"
    :disabled="ctx.disabled.value"
    class="w-fit"
    @click="ctx.fire(node.action)"
  >
    <Spinner v-if="ctx.firingId.value === node.action.id" />
    {{ node.label }}
  </Button>
</template>
