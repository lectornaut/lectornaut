import {
  ACCENT_FAMILIES,
  ANCHOR_FAMILY,
  BASE_FAMILIES,
  DESTRUCTIVE_FAMILY,
  NEUTRAL_MUTED_SHADE,
  paletteVar,
  RING_SHADE,
  STATUS_FAMILIES,
  type AccentFamily,
  type BaseFamily,
} from "../../utils/theme/families.ts"
import {
  buildBaseTokens,
  LINK_MIN_CONTRAST,
  paletteColor,
  pickContrastVar,
  readableShade,
  readableStatusShade,
  RING_MIN_CONTRAST,
  THEME_COLOR_ALPHA_TOKENS,
  type BaseSourceToken,
} from "../../utils/theme/tokens.ts"

export type ThemeMode = "light" | "dark"

const LIGHT_MODE: ThemeMode = "light"
const DARK_MODE: ThemeMode = "dark"

const FONT_TOKENS = {
  sans: '"Geist Variable", sans-serif',
  serif: '"Bricolage Grotesque Variable", serif',
  mono: '"Geist Mono Variable", monospace',
} as const

const SIZE_TOKENS = {
  xs: "var(--text-xs)",
  sm: "var(--text-sm)",
  base: "var(--text-base)",
  lg: "var(--text-lg)",
  xl: "var(--text-xl)",
} as const

const LIGHT_ACCENT_SHADES = {
  primary: 300,
  charts: [500, 600, 700, 800, 900],
} as const
// Charts 1–2 (the common two-series pair, and the first avatar tones) match
// light, so a chart reads the same in both modes: 600 is the one shade near
// 3:1 on both cards across every accent. Charts 3–5 step away from the floor.
const DARK_ACCENT_SHADES = {
  primary: 700,
  charts: [500, 600, 400, 300, 200],
} as const

type ThemeTokens = Record<string, string>

// Every alpha is 100% by default: with no native material behind the page
// (the browser, Windows/Linux, translucency off) a translucent layer only
// shows whatever the host paints, so the look stops being ours.
// `:root[data-vibrancy]` in index.css lowers chrome/bg/sidebar where macOS
// vibrancy is really there.
export const BACKGROUND_ALPHA_DEFAULTS = {
  "--bg-alpha": "100%",
  "--chrome-alpha": "100%",
  "--card-alpha": "100%",
  "--popover-alpha": "100%",
  "--secondary-alpha": "100%",
  "--muted-alpha": "100%",
  "--accent-alpha": "100%",
  "--sidebar-alpha": "100%",
  "--sidebar-primary-alpha": "100%",
  "--sidebar-accent-alpha": "100%",
  "--primary-alpha": "100%",
  "--destructive-alpha": "100%",
  "--foreground-alpha": "100%",
  "--card-foreground-alpha": "100%",
  "--popover-foreground-alpha": "100%",
  "--secondary-foreground-alpha": "100%",
  "--muted-foreground-alpha": "100%",
  "--accent-foreground-alpha": "100%",
  "--border-alpha": "100%",
  "--input-alpha": "100%",
  "--sidebar-foreground-alpha": "100%",
  "--sidebar-primary-foreground-alpha": "100%",
  "--sidebar-accent-foreground-alpha": "100%",
  "--sidebar-border-alpha": "100%",
  "--primary-foreground-alpha": "100%",
  "--destructive-foreground-alpha": "100%",
  "--success-alpha": "100%",
  "--warning-alpha": "100%",
  "--info-alpha": "100%",
  "--ring-alpha": "100%",
  "--sidebar-ring-alpha": "100%",
  "--link-alpha": "100%",
  "--chart-1-alpha": "100%",
  "--chart-2-alpha": "100%",
  "--chart-3-alpha": "100%",
  "--chart-4-alpha": "100%",
  "--chart-5-alpha": "100%",
} satisfies ThemeTokens

// Per-source-token palette shades for the two base renderers. Both expand
// through the shared `buildBaseTokens` graph, so only the source values (and,
// for presets, the white/near-black background) differ between them.
// - The surfaces mirror: each dark step sits ~1.25x the light step's distance
//   from its floor (OKLab L off white / off the 950 floor), the usual allowance
//   for dark UIs, so both modes read equally layered:
//     card  0.027 / 0.034   muted  0.059 / 0.073
//     secondary  0.078 / 0.095   input  0.105 / 0.122
//   Tailwind's own stops are uneven at the dark end, hence 75/925/890.
// - Same order in both modes: card < muted < secondary < input, away from the
//   floor. (Dark used to put secondary == card, below muted.)
// - Destructive is measured on `card` (where it sits).
const PRESET_SOURCE_SHADES = {
  light: {
    foreground: 800,
    card: 75,
    "card-foreground": 900,
    secondary: 200,
    muted: NEUTRAL_MUTED_SHADE.light,
    "muted-foreground": 600,
    input: 250,
  },
  dark: {
    foreground: 200,
    card: 925,
    "card-foreground": 100,
    secondary: 850,
    muted: NEUTRAL_MUTED_SHADE.dark,
    "muted-foreground": 400,
    input: 800,
  },
} satisfies Record<
  ThemeMode,
  Record<Exclude<BaseSourceToken, "background" | "border">, number>
>

const ACCENT_BASE_SOURCE_SHADES = {
  light: {
    background: 50,
    foreground: 950,
    card: 100,
    "card-foreground": 950,
    secondary: 200,
    muted: NEUTRAL_MUTED_SHADE.light,
    "muted-foreground": 600,
    input: 250,
  },
  // Dark mirrors the light offsets above, as in the presets.
  dark: {
    background: 950,
    foreground: 50,
    card: 925,
    "card-foreground": 100,
    secondary: 850,
    muted: NEUTRAL_MUTED_SHADE.dark,
    "muted-foreground": 400,
    input: 800,
  },
} satisfies Record<
  ThemeMode,
  Record<Exclude<BaseSourceToken, "border">, number>
>

function withReadableMutedText<
  T extends { muted: number; "muted-foreground": number },
>(family: AccentFamily | BaseFamily, shades: T, mode: ThemeMode): T {
  return {
    ...shades,
    "muted-foreground": readableShade(
      family,
      shades["muted-foreground"],
      paletteColor(family, shades.muted),
      mode
    ),
  }
}

// Preset base: the active base family's shades on a white (light) or
// near-black (dark) surface. Dark never sits on pure black (a lighter card on a
// tinted floor gives depth), but the floor is family-950 cut 50/50 with
// neutral-950: cool families (slate, gray) otherwise read as stock
// blue-charcoal. Half the chroma keeps the family's cast without the blue.
export function buildPresetBaseTokens(
  family: BaseFamily,
  mode: ThemeMode
): ThemeTokens {
  const shades = withReadableMutedText(family, PRESET_SOURCE_SHADES[mode], mode)

  return {
    ...buildBaseTokens(
      (token) =>
        token === "background"
          ? mode === LIGHT_MODE
            ? "var(--color-white)"
            : `color-mix(in oklab, ${paletteVar(family, 950)} 50%, ${paletteVar(ANCHOR_FAMILY, 950)})`
          : token === "border"
            ? borderBetween(family, shades)
            : paletteVar(family, shades[token]),
      (target) => `var(--${target})`
    ),
    ...buildStatusTokens(paletteColor(family, shades.card), mode),
  }
}

// Accent-as-base (`data-base="accent"`): an accent family tinting every
// surface, so the background itself carries the hue.
export function buildAccentBaseTokens(
  family: AccentFamily,
  mode: ThemeMode
): ThemeTokens {
  const shades = withReadableMutedText(
    family,
    ACCENT_BASE_SOURCE_SHADES[mode],
    mode
  )

  return {
    ...buildBaseTokens(
      (token) =>
        token === "border"
          ? borderBetween(family, shades)
          : paletteVar(family, shades[token]),
      (target) => `var(--${target})`
    ),
    ...buildStatusTokens(paletteColor(family, shades.card), mode),
    // Higher specificity than the accent block: re-check the ring on this
    // accent-tinted surface instead of the neutral one.
    ...buildRingTokens(family, paletteColor(family, shades.muted), mode),
  }
}

// Border sits two-thirds of the way from `muted` to `input`: distinct from
// muted fills (selected rows, drawers) on tinted bases too, still quieter
// than a full `input` step.
function borderBetween(
  family: AccentFamily | BaseFamily,
  shades: { muted: number; input: number }
): string {
  return `color-mix(in oklab, ${paletteVar(family, shades.muted)}, ${paletteVar(family, shades.input)} 67%)`
}

// Ring and link hue from the accent family, each shade stepped until it reads
// on `against` (the hover surface, the worst common floor): the ring as a
// focus indicator (3.3), the link as body text (AA 4.5). `--primary` is a pale
// FILL shade and must never be used as text; accent-coloured text is `--link`.
function buildRingTokens(
  family: AccentFamily | BaseFamily,
  against: string,
  mode: ThemeMode
): ThemeTokens {
  const readable = (min: number) =>
    paletteVar(
      family,
      readableShade(family, RING_SHADE[mode], against, mode, min)
    )
  const ring = readable(RING_MIN_CONTRAST)
  return {
    "--ring": ring,
    "--sidebar-ring": ring,
    "--link": readable(LINK_MIN_CONTRAST),
  }
}

function buildStatusTokens(floor: string, mode: ThemeMode): ThemeTokens {
  const shade = readableStatusShade(DESTRUCTIVE_FAMILY, floor, mode)
  const tokens: ThemeTokens = {
    "--destructive": paletteVar(DESTRUCTIVE_FAMILY, shade),
    "--destructive-foreground": pickContrastVar(
      paletteColor(DESTRUCTIVE_FAMILY, shade)
    ),
  }
  for (const [role, family] of Object.entries(STATUS_FAMILIES)) {
    tokens[`--${role}`] = paletteVar(
      family,
      readableStatusShade(family, floor, mode)
    )
  }
  return tokens
}

export function buildAccentTokens(
  family: AccentFamily | BaseFamily,
  mode: ThemeMode
): ThemeTokens {
  const shades = mode === LIGHT_MODE ? LIGHT_ACCENT_SHADES : DARK_ACCENT_SHADES
  const primary = paletteColor(family, shades.primary)

  return {
    "--primary": paletteVar(family, shades.primary),
    "--primary-foreground": pickContrastVar(primary),
    ...buildRingTokens(
      family,
      paletteColor(ANCHOR_FAMILY, NEUTRAL_MUTED_SHADE[mode]),
      mode
    ),
    "--chart-1": paletteVar(family, shades.charts[0]),
    "--chart-2": paletteVar(family, shades.charts[1]),
    "--chart-3": paletteVar(family, shades.charts[2]),
    "--chart-4": paletteVar(family, shades.charts[3]),
    "--chart-5": paletteVar(family, shades.charts[4]),
  }
}

export function generateThemeCss() {
  const sections = [
    "/* Generated by src/plugins/theme/generateThemesCssPlugin.ts. Do not edit by hand. */",
    "@layer base {",
    indent(serializeBlock(":root", buildRootFallbackTokens())),
    "",
    indent(comment("Typography & Scale")),
    ...Object.entries(FONT_TOKENS).flatMap(([fontId, value]) => [
      indent(
        serializeBlock(`:root[data-font="${fontId}"]`, { "--flex": value })
      ),
      "",
    ]),
    ...Object.entries(SIZE_TOKENS).flatMap(([sizeId, value]) => [
      indent(
        serializeBlock(`:root[data-size="${sizeId}"]`, { "--size": value })
      ),
      "",
    ]),
    indent(comment("Theme Scheme")),
    indent(
      serializeBlock(':root[data-theme="light"]', { "color-scheme": "light" })
    ),
    "",
    indent(
      serializeBlock(':root[data-theme="dark"]', { "color-scheme": "dark" })
    ),
    "",
    indent(comment("Preset Base Palettes")),
    ...BASE_FAMILIES.flatMap((family) => [
      indent(
        serializeBlock(
          `:root[data-theme="light"][data-base="${family}"]`,
          buildPresetBaseTokens(family, LIGHT_MODE)
        )
      ),
      "",
      indent(
        serializeBlock(
          `:root[data-theme="dark"][data-base="${family}"]`,
          buildPresetBaseTokens(family, DARK_MODE)
        )
      ),
      "",
    ]),
    indent(comment("Preset Accent Tokens")),
    ...ACCENT_FAMILIES.flatMap((family) => [
      indent(
        serializeBlock(
          `:root[data-theme="light"][data-accent="${family}"]`,
          buildAccentTokens(family, LIGHT_MODE)
        )
      ),
      "",
      indent(
        serializeBlock(
          `:root[data-theme="dark"][data-accent="${family}"]`,
          buildAccentTokens(family, DARK_MODE)
        )
      ),
      "",
    ]),
    indent(comment('Base Accent Tokens (`data-accent="base"`)')),
    ...BASE_FAMILIES.flatMap((family) => [
      indent(
        serializeBlock(
          `:root[data-theme="light"][data-base="${family}"][data-accent="base"]`,
          buildAccentTokens(family, LIGHT_MODE)
        )
      ),
      "",
      indent(
        serializeBlock(
          `:root[data-theme="dark"][data-base="${family}"][data-accent="base"]`,
          buildAccentTokens(family, DARK_MODE)
        )
      ),
      "",
    ]),
    indent(comment('Accent Base Palettes (`data-base="accent"`)')),
    ...ACCENT_FAMILIES.flatMap((family) => [
      indent(
        serializeBlock(
          `:root[data-theme="light"][data-base="accent"][data-accent="${family}"]`,
          buildAccentBaseTokens(family, LIGHT_MODE)
        )
      ),
      "",
      indent(
        serializeBlock(
          `:root[data-theme="dark"][data-base="accent"][data-accent="${family}"]`,
          buildAccentBaseTokens(family, DARK_MODE)
        )
      ),
      "",
    ]),
  ]

  return `${trimTrailingEmptyLines(sections).join("\n")}\n}\n`
}

function buildRootFallbackTokens(): ThemeTokens {
  return {
    "--flex": FONT_TOKENS.sans,
    "--size": SIZE_TOKENS.base,
    "color-scheme": "light",
    ...BACKGROUND_ALPHA_DEFAULTS,
    ...buildPresetBaseTokens(ANCHOR_FAMILY, LIGHT_MODE),
    ...buildAccentTokens(ANCHOR_FAMILY, LIGHT_MODE),
  }
}

function comment(title: string) {
  return `/* ${title} */`
}

function serializeBlock(selector: string, declarations: ThemeTokens) {
  const lines = [`${selector} {`]
  let previousWasCustomProperty: boolean | null = null

  for (const [name, value] of Object.entries(declarations)) {
    const isCustomProperty = name.startsWith("--")

    if (
      previousWasCustomProperty !== null &&
      previousWasCustomProperty !== isCustomProperty
    ) {
      lines.push("")
    }

    const alias = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
    const color =
      alias &&
      (THEME_COLOR_ALPHA_TOKENS.has(name) ||
        THEME_COLOR_ALPHA_TOKENS.has(alias))
        ? (declarations[alias] ?? value)
        : value
    const serializedValue = THEME_COLOR_ALPHA_TOKENS.has(name)
      ? `--alpha(${color} / var(${THEME_COLOR_ALPHA_TOKENS.get(name)}))`
      : color

    const declaration = `  ${name}: ${serializedValue};`
    if (THEME_COLOR_ALPHA_TOKENS.has(name) && declaration.length + 2 > 80) {
      lines.push(
        `  ${name}: --alpha(`,
        `    ${color} / var(${THEME_COLOR_ALPHA_TOKENS.get(name)})`,
        "  );"
      )
    } else {
      lines.push(declaration)
    }
    previousWasCustomProperty = isCustomProperty
  }

  lines.push("}")

  return lines.join("\n")
}

function indent(value: string) {
  return value
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n")
}

function trimTrailingEmptyLines(lines: string[]) {
  const trimmed = [...lines]

  while (trimmed.at(-1) === "") {
    trimmed.pop()
  }

  return trimmed
}
