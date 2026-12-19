// Shared shape + math behind both theme renderers (the build-time preset CSS
// generator and the runtime custom-color applier). Everything that used to be
// duplicated between `src/plugins/theme/themeGenerator.ts` and
// `src/utils/theme/customTheme.ts` — the token shape, the contrast picker, the
// neutral surfaces — lives here exactly once.
//
// Imports stay relative so the build-time generator can pull this in from
// inside the Vite config (where the `@/` alias isn't wired yet).

import colors from "tailwindcss/colors"
import { getContrastRatio, mix, parseCssColor, rgbToHex } from "./color.ts"
import {
  ANCHOR_FAMILY,
  DARK_SURFACE_SHADE,
  LIGHT_SURFACE_SHADE,
  paletteBetween,
  paletteVar,
  STATUS_SHADE,
} from "./families.ts"

// ── Palette readers ─────────────────────────────────────────────────────────

// Raw palette value (an oklch string in Tailwind v4) straight from the JS
// colors object. Throws loudly at generation time if a family/shade is absent.
export function paletteColor(family: string, shade: number): string {
  // In-between shade, as in `paletteVar` (sRGB mix: close enough for contrast).
  const between = paletteBetween(shade)
  if (between) {
    return mix(
      paletteColor(family, between.lo),
      paletteColor(family, between.hi),
      between.weight
    )
  }
  const palette = (colors as Record<string, Record<number, string>>)[family]
  const value = palette?.[shade]

  if (typeof value !== "string") {
    throw new Error(`Missing Tailwind color for ${family}-${shade}`)
  }

  return value
}

// Same value normalized to a `#rrggbb` hex — the form the custom-color picker
// and `normalizeHexColor` expect.
export function paletteHex(family: string, shade: number): string {
  return rgbToHex(parseCssColor(paletteColor(family, shade)))
}

// ── Neutral surfaces (the one anchor both renderers share) ──────────────────

export const LIGHT_SURFACE_VAR = paletteVar(ANCHOR_FAMILY, LIGHT_SURFACE_SHADE)
export const DARK_SURFACE_VAR = paletteVar(ANCHOR_FAMILY, DARK_SURFACE_SHADE)
export const LIGHT_SURFACE_COLOR = paletteColor(
  ANCHOR_FAMILY,
  LIGHT_SURFACE_SHADE
)
export const DARK_SURFACE_COLOR = paletteColor(
  ANCHOR_FAMILY,
  DARK_SURFACE_SHADE
)

// The single contrast picker. Returns whichever surface var reads better
// against `color`, by plain WCAG ratio. Every button fill (preset or custom,
// primary or destructive) goes through this one rule: no per-path bias.
export function pickContrastVar(color: string): string {
  return getContrastRatio(color, LIGHT_SURFACE_COLOR) >=
    getContrastRatio(color, DARK_SURFACE_COLOR)
    ? LIGHT_SURFACE_VAR
    : DARK_SURFACE_VAR
}

// ── Readable text on tinted surfaces ────────────────────────────────────────
//
// Neutral bases clear these at their default shade; tinted bases
// (accent-as-base, custom) can't, so every renderer steps a shade toward the
// contrast end until the text reads on its surface.
//
// `muted-foreground` on `muted` (hover row / muted surface): WCAG AA body.
export const MUTED_TEXT_MIN_CONTRAST = 4.5
// `--link` (accent-coloured text) is AA body text too, but preset accents are
// checked against the NEUTRAL hover surface while tinted bases (zinc, mauve,
// olive...) sit a hair darker; the headroom keeps every base x accent pair
// above 4.5 on its own hover row (4.5 alone left 9 of 360 at 4.40-4.49).
export const LINK_MIN_CONTRAST = 4.8
// `text-destructive` sits on its own tint (`bg-destructive/10` in light,
// `/20` in dark on the button) over the base floor; it must reach AA there.
export const DESTRUCTIVE_TINT = { light: 0.1, dark: 0.2 } as const

// Focus indicator (`border-ring`) vs adjacent surface: WCAG 1.4.11 asks 3;
// 3.3 against `muted` leaves headroom for the field fill (`bg-input/50`) the
// ring outlines, which sits a touch closer to the ring than `muted` does.
export const RING_MIN_CONTRAST = 3.3

// Blend-based twin of `readableShade` for custom colors: push `color` toward
// `target` from `ratio` until it reads on `against`.
export function readableMix(
  color: string,
  target: string,
  ratio: number,
  against: string,
  min: number
): string {
  let result = mix(color, target, ratio)
  while (ratio < 0.95 && getContrastRatio(result, against) < min) {
    ratio += 0.05
    result = mix(color, target, ratio)
  }
  return result
}

// First palette shade from `start`, stepping toward the contrast end (darker
// in light mode, lighter in dark), that reads on `against`.
export function readableShade(
  family: string,
  start: number,
  against: string,
  mode: "light" | "dark",
  min = MUTED_TEXT_MIN_CONTRAST
): number {
  const step = mode === "light" ? 100 : -100
  let shade = start
  while (
    shade + step >= 100 &&
    shade + step <= 900 &&
    getContrastRatio(paletteColor(family, shade), against) < min
  ) {
    shade += step
  }
  return shade
}

// Destructive is fixed-hue (red) but its readable shade depends on the
// surface, so it is a BASE token: every base renderer emits it.
export const DESTRUCTIVE_TOKEN_NAMES = [
  "--destructive",
  "--destructive-foreground",
] as const

// success / warning / info: same rule, text-only (no filled buttons, so no
// `-foreground` pair).
export const STATUS_TOKEN_NAMES = ["--success", "--warning", "--info"] as const

export function readableStatusShade(
  family: string,
  floor: string,
  mode: "light" | "dark"
): number {
  // Measure against the real backdrop: the floor with this red's own tint
  // mixed in, so a darker (or tinted) floor can't slip under AA.
  const step = mode === "light" ? 100 : -100
  const reads = (shade: number) => {
    const hue = paletteColor(family, shade)
    return (
      getContrastRatio(hue, mix(floor, hue, DESTRUCTIVE_TINT[mode])) >=
      MUTED_TEXT_MIN_CONTRAST
    )
  }
  let shade: number = STATUS_SHADE[mode]
  while (shade + step >= 100 && shade + step <= 900 && !reads(shade)) {
    shade += step
  }
  return shade
}

// ── Base token graph ────────────────────────────────────────────────────────
//
// The 21 base tokens, in CSS emission order. A `source` token carries a real
// value; an `alias` token mirrors a source (the build-time renderer emits
// `var(--<of>)`, the runtime renderer copies the resolved value). This ordered
// list is the ONE definition of the base token shape: both renderers and the
// runtime clear-list derive from it, so they can't drift. The order is
// load-bearing — `theme.css` is generated from it and diffed in review.

export const BASE_SOURCE_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "secondary",
  "muted",
  "muted-foreground",
  "input",
  "border",
] as const

export type BaseSourceToken = (typeof BASE_SOURCE_TOKENS)[number]

type BaseTokenEntry =
  | { token: BaseSourceToken; kind: "source" }
  | { token: string; kind: "alias"; of: BaseSourceToken }

export const BASE_TOKEN_GRAPH: readonly BaseTokenEntry[] = [
  { token: "background", kind: "source" },
  { token: "foreground", kind: "source" },
  { token: "card", kind: "source" },
  { token: "card-foreground", kind: "source" },
  { token: "popover", kind: "alias", of: "background" },
  { token: "popover-foreground", kind: "alias", of: "foreground" },
  { token: "secondary", kind: "source" },
  { token: "secondary-foreground", kind: "alias", of: "foreground" },
  { token: "muted", kind: "source" },
  { token: "muted-foreground", kind: "source" },
  { token: "accent", kind: "alias", of: "muted" },
  { token: "accent-foreground", kind: "alias", of: "card-foreground" },
  // Own source, two-thirds of the way from `muted` to `input`: a selected row is
  // `bg-muted` and its `border-b` divider vanished when border aliased muted.
  { token: "border", kind: "source" },
  // Own source, one step past `muted`: controls (checkbox, switch, field fill)
  // must stay visible on `accent`/`muted` hover rows, which alias `muted`.
  { token: "input", kind: "source" },
  { token: "sidebar", kind: "alias", of: "card" },
  { token: "sidebar-foreground", kind: "alias", of: "card-foreground" },
  { token: "sidebar-primary", kind: "alias", of: "foreground" },
  { token: "sidebar-primary-foreground", kind: "alias", of: "card" },
  { token: "sidebar-accent", kind: "alias", of: "muted" },
  { token: "sidebar-accent-foreground", kind: "alias", of: "card-foreground" },
  { token: "sidebar-border", kind: "alias", of: "border" },
]

export const BASE_TOKEN_NAMES = [
  ...BASE_TOKEN_GRAPH.map((entry) => `--${entry.token}`),
  ...DESTRUCTIVE_TOKEN_NAMES,
  ...STATUS_TOKEN_NAMES,
]

export const BACKGROUND_TOKENS = new Map([
  ["--background", "--bg-alpha"],
  ["--card", "--card-alpha"],
  ["--popover", "--popover-alpha"],
  ["--secondary", "--secondary-alpha"],
  ["--muted", "--muted-alpha"],
  ["--accent", "--accent-alpha"],
  ["--sidebar", "--sidebar-alpha"],
  ["--sidebar-primary", "--sidebar-primary-alpha"],
  ["--sidebar-accent", "--sidebar-accent-alpha"],
  ["--primary", "--primary-alpha"],
  ["--destructive", "--destructive-alpha"],
])

// The 10 accent tokens, in emission order. Accents don't form a clean
// source/alias graph (presets pick discrete shades, custom blends derived
// steps), so this is just the shared name list for the runtime clear-list.
export const ACCENT_TOKEN_NAMES = [
  "--primary",
  "--primary-foreground",
  "--ring",
  "--sidebar-ring",
  "--link",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
] as const

export const THEME_COLOR_ALPHA_TOKENS = new Map(
  [...BASE_TOKEN_NAMES, ...ACCENT_TOKEN_NAMES].map((name) => [
    name,
    BACKGROUND_TOKENS.get(name) ?? `${name}-alpha`,
  ])
)

// Expand the base graph into a full token record. `source(token)` supplies the
// value for source tokens; `alias(target)` supplies the value an alias takes —
// a `var(--target)` reference at build time, or the resolved source value at
// runtime.
export function buildBaseTokens(
  source: (token: BaseSourceToken) => string,
  alias: (target: BaseSourceToken) => string
): Record<string, string> {
  const tokens: Record<string, string> = {}

  for (const entry of BASE_TOKEN_GRAPH) {
    tokens[`--${entry.token}`] =
      entry.kind === "source" ? source(entry.token) : alias(entry.of)
  }

  return tokens
}
