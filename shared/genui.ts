/**
 * Generative UI contract — the ONE schema for chat surfaces the model renders
 * with the `renderUI` tool.
 *
 * The model emits a declarative component tree (JSON), never code. Functions
 * validate it in the tool handler (returning issues so the model can retry);
 * the client re-validates and maps each node `type` onto a vendored
 * shadcn-vue primitive. No HTML, no script, no iframe.
 *
 * Wire shape: the tool takes the tree as a JSON STRING (`spec`). Genkit's
 * Gemini converter drops untyped/free-form object params, and providers handle
 * recursive JSON Schema poorly, so a string is the one shape every provider
 * passes through intact. `parseGenUISpec` owns the parse + validate.
 *
 * Interactions: an input may name an `onChange` action, a button names an
 * `action`. Firing one sends a normal user turn carrying `GenUIAction`
 * (validated server-side by `genUIActionSchema`) — the model then answers,
 * usually by re-rendering the same `surfaceId`, which replaces the surface.
 */
import { z } from "zod"

export const GENUI_TOOL_NAME = "renderUI"

export const GENUI_LIMITS = {
  maxDepth: 8,
  maxNodes: 150,
  maxString: 2000,
  maxSpecChars: 32_000,
  maxTableRows: 50,
  maxChartPoints: 200,
  maxOptions: 30,
  maxActionValues: 20,
} as const

/**
 * Bare marks the model may place (mapped to Phosphor in the client facade).
 * An allowlist, so a spec can never name an arbitrary component.
 */
export const GENUI_ICONS = [
  "trend-up",
  "trend-down",
  "check",
  "warning",
  "info",
  "calendar",
  "clock",
  "map-pin",
] as const
export type GenUIIconName = (typeof GENUI_ICONS)[number]

const text = z.string().max(GENUI_LIMITS.maxString)
const label = z.string().min(1).max(200)
/** Field / action identifier: also the key in the surface's state. */
const ident = z
  .string()
  .regex(/^[A-Za-z][\w-]{0,39}$/, "Use letters, digits, - or _")
const httpsUrl = z
  .string()
  .max(GENUI_LIMITS.maxString)
  .refine((v) => {
    try {
      return new URL(v).protocol === "https:"
    } catch {
      return false
    }
  }, "Must be an https:// URL")
/** ISO calendar date, `YYYY-MM-DD`. */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
const scalar = z.union([
  z.string().max(GENUI_LIMITS.maxString),
  z.number(),
  z.null(),
])

const option = z.object({ value: z.string().min(1).max(200), label })
const options = z.array(option).min(1).max(GENUI_LIMITS.maxOptions)

export const genUIActionRefSchema = z.object({
  /** Action id, echoed back to the model in the user turn. */
  id: ident,
  /** Field names whose current values ride along. Default: every field. */
  collect: z.array(ident).max(GENUI_LIMITS.maxActionValues).optional(),
})

// Inputs share `name` (state key), `label`, `description` (hint under the
// field), `required` (an action collecting it won't fire while it's empty),
// and `onChange` (fire an action on every change — e.g. a calendar that
// re-queries the moment a day is picked).
const field = {
  name: ident,
  label: label.optional(),
  description: z.string().max(200).optional(),
  required: z.boolean().optional(),
  onChange: genUIActionRefSchema.optional(),
}

const leafNodes = [
  z.object({
    type: z.literal("text"),
    text,
    variant: z.enum(["body", "muted", "small", "lead"]).optional(),
  }),
  z.object({
    type: z.literal("heading"),
    text: label,
    level: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional(),
  }),
  z.object({
    type: z.literal("stat"),
    label,
    value: z.union([z.string().max(80), z.number()]),
    unit: z.string().max(20).optional(),
    delta: z.string().max(40).optional(),
    trend: z.enum(["up", "down", "flat"]).optional(),
  }),
  z.object({
    type: z.literal("badge"),
    text: z.string().min(1).max(40),
    variant: z
      .enum(["default", "secondary", "outline", "destructive"])
      .optional(),
  }),
  z.object({
    type: z.literal("image"),
    src: httpsUrl,
    alt: label,
    aspectRatio: z.number().min(0.25).max(4).optional(),
  }),
  z.object({ type: z.literal("link"), text: label, href: httpsUrl }),
  z.object({
    type: z.literal("icon"),
    name: z.enum(GENUI_ICONS),
    label: label.optional(),
  }),
  z.object({ type: z.literal("separator") }),
  z.object({
    type: z.literal("progress"),
    value: z.number().min(0).max(100),
    label: label.optional(),
  }),
  z.object({
    type: z.literal("alert"),
    title: label,
    description: text.optional(),
    variant: z.enum(["default", "destructive"]).optional(),
  }),
  z.object({
    type: z.literal("list"),
    items: z
      .array(
        z.object({
          title: label,
          description: text.optional(),
          meta: z.string().max(80).optional(),
          href: httpsUrl.optional(),
        })
      )
      .min(1)
      .max(GENUI_LIMITS.maxTableRows),
  }),
  z.object({
    type: z.literal("table"),
    columns: z
      .array(
        z.object({
          key: ident,
          label,
          align: z.enum(["start", "end"]).optional(),
        })
      )
      .min(1)
      .max(8),
    rows: z.array(z.record(z.string(), scalar)).max(GENUI_LIMITS.maxTableRows),
  }),
  z.object({
    type: z.literal("chart"),
    kind: z.enum(["line", "bar", "area"]),
    xKey: ident,
    series: z
      .array(z.object({ key: ident, label }))
      .min(1)
      .max(4),
    data: z
      .array(z.record(z.string(), scalar))
      .min(1)
      .max(GENUI_LIMITS.maxChartPoints),
  }),
  // ── Inputs ──
  z.object({
    type: z.literal("calendar"),
    ...field,
    min: isoDate.optional(),
    max: isoDate.optional(),
  }),
  z.object({
    type: z.literal("range-calendar"),
    ...field,
    min: isoDate.optional(),
    max: isoDate.optional(),
  }),
  z.object({
    type: z.literal("select"),
    ...field,
    options,
    placeholder: z.string().max(80).optional(),
  }),
  z.object({ type: z.literal("radio-group"), ...field, options }),
  z.object({
    type: z.literal("toggle-group"),
    ...field,
    options,
    multiple: z.boolean().optional(),
  }),
  z.object({ type: z.literal("checkbox"), ...field, label }),
  z.object({ type: z.literal("switch"), ...field, label }),
  z.object({
    type: z.literal("slider"),
    ...field,
    min: z.number(),
    max: z.number(),
    step: z.number().positive().optional(),
  }),
  z.object({
    type: z.literal("input"),
    ...field,
    inputType: z.enum(["text", "number", "email", "time"]).optional(),
    placeholder: z.string().max(80).optional(),
  }),
  z.object({
    type: z.literal("textarea"),
    ...field,
    placeholder: z.string().max(80).optional(),
  }),
  // ── Action ──
  z.object({
    type: z.literal("button"),
    label,
    action: genUIActionRefSchema,
    variant: z.enum(["default", "secondary", "ghost"]).optional(),
  }),
] as const

type LeafNode = z.infer<(typeof leafNodes)[number]>
export type GenUINode =
  | LeafNode
  | {
      type: "stack"
      direction?: "row" | "column"
      gap?: "sm" | "md" | "lg"
      align?: "start" | "center" | "end" | "between"
      children: GenUINode[]
    }
  | { type: "grid"; columns?: 1 | 2 | 3 | 4; children: GenUINode[] }
  | {
      type: "card"
      title?: string
      description?: string
      children?: GenUINode[]
      footer?: GenUINode[]
    }
  | {
      type: "tabs"
      tabs: { value: string; label: string; children: GenUINode[] }[]
    }

const children = z.lazy(() =>
  z.array(genUINodeSchema).max(GENUI_LIMITS.maxNodes)
)

export const genUINodeSchema: z.ZodType<GenUINode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    ...leafNodes,
    z.object({
      type: z.literal("stack"),
      direction: z.enum(["row", "column"]).optional(),
      gap: z.enum(["sm", "md", "lg"]).optional(),
      align: z.enum(["start", "center", "end", "between"]).optional(),
      children,
    }),
    z.object({
      type: z.literal("grid"),
      columns: z
        .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
        .optional(),
      children,
    }),
    z.object({
      type: z.literal("card"),
      title: label.optional(),
      description: text.optional(),
      children: children.optional(),
      footer: children.optional(),
    }),
    z.object({
      type: z.literal("tabs"),
      tabs: z
        .array(z.object({ value: ident, label, children }))
        .min(1)
        .max(6),
    }),
  ])
)

/** Field values — what a surface's local state (and an action payload) holds. */
export const genUIValueSchema = z.union([
  z.string().max(GENUI_LIMITS.maxString),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(GENUI_LIMITS.maxOptions),
  z.object({ start: isoDate, end: isoDate }),
])
export type GenUIValue = z.infer<typeof genUIValueSchema>

export const genUISpecSchema = z.object({
  /** Stable id: rendering the same id again REPLACES that surface. */
  surfaceId: ident,
  title: label.optional(),
  root: genUINodeSchema,
  /** Initial field values, keyed by input `name`. */
  state: z.record(ident, genUIValueSchema).optional(),
})
export type GenUISpec = z.infer<typeof genUISpecSchema>

/** The `uiAction` field on `sendBotMessage` — untrusted user input. */
export const genUIActionSchema = z.object({
  surfaceId: ident,
  actionId: ident,
  values: z
    .record(ident, genUIValueSchema)
    .refine(
      (v) => Object.keys(v).length <= GENUI_LIMITS.maxActionValues,
      "Too many values"
    ),
})
export type GenUIAction = z.infer<typeof genUIActionSchema>

/** Thread-message metadata key carrying the JSON `GenUIAction` of a turn. */
export const GENUI_ACTION_METADATA_KEY = "lectornautUiAction"

/**
 * The user-turn text a fired action becomes — what the model reads. Built the
 * same way on both sides (server from the validated action, client for the
 * optimistic bubble) so the reconcile is a no-op.
 */
export const genUIActionText = (a: GenUIAction): string =>
  `[UI action] "${a.actionId}" on surface "${a.surfaceId}" with values ${JSON.stringify(a.values)}`

/** Depth + node-count walk (zod can't express either). */
function treeIssues(root: GenUINode): string[] {
  let count = 0
  let tooDeep = false
  const walk = (node: GenUINode, depth: number) => {
    count++
    if (depth > GENUI_LIMITS.maxDepth) tooDeep = true
    const kids: GenUINode[] =
      node.type === "tabs"
        ? node.tabs.flatMap((t) => t.children)
        : node.type === "card"
          ? [...(node.children ?? []), ...(node.footer ?? [])]
          : "children" in node
            ? node.children
            : []
    for (const kid of kids) walk(kid, depth + 1)
  }
  walk(root, 1)
  const issues: string[] = []
  if (tooDeep)
    issues.push(`Tree is deeper than ${GENUI_LIMITS.maxDepth} levels.`)
  if (count > GENUI_LIMITS.maxNodes)
    issues.push(
      `Tree has ${count} nodes; the limit is ${GENUI_LIMITS.maxNodes}.`
    )
  return issues
}

export type GenUIParseResult =
  { ok: true; spec: GenUISpec } | { ok: false; errors: string[] }

/**
 * Parse + validate a `renderUI` call. Accepts the tool input as the model sent
 * it (`spec` is a JSON string of `{ root, state? }`). Errors are short,
 * model-readable lines (path: message), capped so a broken tree can't flood
 * the context.
 */
export function parseGenUISpec(input: {
  surfaceId: unknown
  title?: unknown
  spec: unknown
}): GenUIParseResult {
  if (typeof input.spec !== "string")
    return { ok: false, errors: ["spec must be a JSON string."] }
  if (input.spec.length > GENUI_LIMITS.maxSpecChars)
    return {
      ok: false,
      errors: [`spec is longer than ${GENUI_LIMITS.maxSpecChars} characters.`],
    }
  let body: unknown
  try {
    body = JSON.parse(input.spec)
  } catch {
    return { ok: false, errors: ["spec is not valid JSON."] }
  }
  const candidate = {
    surfaceId: input.surfaceId,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(body && typeof body === "object" ? body : { root: body }),
  }
  const parsed = genUISpecSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    }
  }
  const issues = treeIssues(parsed.data.root)
  return issues.length
    ? { ok: false, errors: issues }
    : { ok: true, spec: parsed.data }
}

export function walkGenUI(root: GenUINode, visit: (node: GenUINode) => void) {
  const walk = (node: GenUINode) => {
    visit(node)
    if (node.type === "tabs") node.tabs.forEach((t) => t.children.forEach(walk))
    else if (node.type === "card")
      [...(node.children ?? []), ...(node.footer ?? [])].forEach(walk)
    else if ("children" in node) node.children.forEach(walk)
  }
  walk(root)
}

type GenUIFieldNode = Exclude<
  Extract<GenUINode, { name: string }>,
  { type: "icon" }
>
const isField = (node: GenUINode): node is GenUIFieldNode =>
  "name" in node && typeof node.name === "string" && node.type !== "icon"

/**
 * Fields an action would send but are required and still empty. A required
 * checkbox/switch must be on, like an HTML `required` checkbox.
 */
export function genUIMissingRequired(
  root: GenUINode,
  names: string[],
  state: Record<string, GenUIValue | undefined>
): string[] {
  const wanted = new Set(names)
  const out: string[] = []
  walkGenUI(root, (node) => {
    if (!isField(node) || !node.required || !wanted.has(node.name)) return
    const v = state[node.name]
    const toggle = node.type === "checkbox" || node.type === "switch"
    if (toggle ? v !== true : isEmptyGenUIValue(v)) out.push(node.name)
  })
  return out
}

/** Every input `name` in a tree — the default `collect` set for an action. */
export function genUIFieldNames(root: GenUINode): string[] {
  const out: string[] = []
  walkGenUI(root, (node) => isField(node) && out.push(node.name))
  return out
}

export const isEmptyGenUIValue = (v: GenUIValue | undefined) =>
  v === undefined ||
  v === null ||
  v === "" ||
  (Array.isArray(v) && v.length === 0)

/**
 * An action in the words the user saw: the button they pressed and each
 * non-empty value under its field label, option values mapped to their
 * labels. Unknown names (spec changed since) fall back to the raw name.
 */
export function describeGenUIAction(
  root: GenUINode,
  action: GenUIAction
): {
  trigger?: string
  fields: { label: string; value: GenUIValue; optionLabels?: string[] }[]
} {
  const byName = new Map<string, GenUIFieldNode>()
  let trigger: string | undefined
  walkGenUI(root, (node) => {
    if (isField(node)) byName.set(node.name, node)
    else if (node.type === "button" && node.action.id === action.actionId)
      trigger ??= node.label
  })
  const fields = Object.entries(action.values)
    .filter(([, v]) => !isEmptyGenUIValue(v))
    .map(([name, value]) => {
      const node = byName.get(name)
      const options = node && "options" in node ? node.options : undefined
      const picked = typeof value === "string" ? [value] : value
      return {
        label: node?.label ?? name,
        value,
        optionLabels:
          options && Array.isArray(picked)
            ? picked.map((v) => options.find((o) => o.value === v)?.label ?? v)
            : undefined,
      }
    })
  return { trigger, fields }
}

/**
 * The model-facing catalog, embedded in the tool description. Kept next to
 * the schema so the two never drift.
 */
export const GENUI_CATALOG_DOC = `spec is a JSON string: {"root": Node, "state"?: {fieldName: value}}.
Node is one of (every node has "type"):
Layout: stack{direction?:"row"|"column",gap?:"sm"|"md"|"lg",align?:"start"|"center"|"end"|"between",children}, grid{columns?:1-4,children}, card{title?,description?,children?,footer?}, tabs{tabs:[{value,label,children}]}, separator.
Display: text{text,variant?:"body"|"muted"|"small"|"lead"}, heading{text,level?:2|3|4}, stat{label,value,unit?,delta?,trend?:"up"|"down"|"flat"}, badge{text,variant?}, image{src(https),alt}, link{text,href(https)}, icon{name:${GENUI_ICONS.join("|")}}, progress{value:0-100,label?}, alert{title,description?,variant?:"default"|"destructive"}, list{items:[{title,description?,meta?,href?(https)}]}, table{columns:[{key,label,align?}],rows:[{key:value}]}, chart{kind:"line"|"bar"|"area",xKey,series:[{key,label}],data:[{...}]}.
Inputs (all take name, label?, description?, required?, onChange?:{id}; a button won't fire while a required field it collects is empty; Enter in an input presses the first button that collects it): calendar{min?,max?} (value "YYYY-MM-DD"), range-calendar (value {start,end}), select{options:[{value,label}],placeholder?}, radio-group{options}, toggle-group{options,multiple?}, checkbox{label}, switch{label}, slider{min,max,step?}, input{inputType?:"text"|"number"|"email"|"time" (time value "HH:MM"),placeholder?}, textarea{placeholder?}.
Action: button{label,action:{id,collect?:[fieldName]},variant?:"default"|"secondary"|"ghost"}.
Limits: depth ${GENUI_LIMITS.maxDepth}, ${GENUI_LIMITS.maxNodes} nodes, table ${GENUI_LIMITS.maxTableRows} rows, chart ${GENUI_LIMITS.maxChartPoints} points. Names/ids: letters, digits, - or _.
Copy: sentence case, a few words per label, no emoji, no em dashes, no filler sections ("Overview"). Put the subject in the card title, not a heading inside it; button labels are short verbs ("Show", "Compare"). Grids and rows reflow to the chat width on their own, so don't size anything for one screen.`
