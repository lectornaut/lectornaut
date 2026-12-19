import { getContrastRatio, mix } from "@/utils/theme/color"
import {
  ANCHOR_FAMILY,
  DESTRUCTIVE_FAMILY,
  NEUTRAL_MUTED_SHADE,
  RING_SHADE,
  STATUS_FAMILIES,
  type AccentFamily,
} from "@/utils/theme/families"
import {
  ACCENT_TOKEN_NAMES,
  BASE_TOKEN_NAMES,
  buildBaseTokens,
  DARK_SURFACE_COLOR,
  LIGHT_SURFACE_COLOR,
  LINK_MIN_CONTRAST,
  MUTED_TEXT_MIN_CONTRAST,
  paletteColor,
  pickContrastVar,
  readableMix,
  readableShade,
  readableStatusShade,
  RING_MIN_CONTRAST,
  THEME_COLOR_ALPHA_TOKENS,
  type BaseSourceToken,
} from "@/utils/theme/tokens"

export type ResolvedThemeMode = "light" | "dark"

// The runtime clear-list: every custom token the applier sets (and therefore
// must remove when a custom theme is switched off). Derived from the shared
// token shape so it can't drift from what the builders below actually emit.
export const CUSTOM_BASE_TOKEN_NAMES = BASE_TOKEN_NAMES
export const CUSTOM_ACCENT_TOKEN_NAMES = ACCENT_TOKEN_NAMES

// How far to blend the user's color toward the mode surface to derive the accent base
const ACCENT_BLEND = { light: 0.6, dark: 0.4 } as const

// Single step distance from primary for ring (away from surface)
const ACCENT_STEP = 0.18

// Chart spread: progressive steps away from surface (chart-1 = primary, no offset)
const CHART_SPREAD = [0.18, 0.3, 0.45, 0.6] as const

export function normalizeHexColor(value: unknown, fallback: string): string {
  const normalizedFallback = String(fallback).toLowerCase()

  if (typeof value !== "string") return normalizedFallback
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) return normalizedFallback

  return value.toLowerCase()
}

export function buildCustomAccentTokens(
  color: string,
  mode: ResolvedThemeMode
): Record<string, string> {
  const surfaceTarget =
    mode === "light" ? LIGHT_SURFACE_COLOR : DARK_SURFACE_COLOR
  const contrastTarget =
    mode === "light" ? DARK_SURFACE_COLOR : LIGHT_SURFACE_COLOR

  const primary = mix(color, surfaceTarget, ACCENT_BLEND[mode])
  // Readable on the neutral hover surface (preset bases); a custom base
  // re-derives it against its own surface in `buildCustomBaseRingTokens`.
  const ring = readableMix(
    primary,
    contrastTarget,
    ACCENT_STEP,
    paletteColor(ANCHOR_FAMILY, NEUTRAL_MUTED_SHADE[mode]),
    RING_MIN_CONTRAST
  )
  const link = readableMix(
    primary,
    contrastTarget,
    ACCENT_STEP,
    paletteColor(ANCHOR_FAMILY, NEUTRAL_MUTED_SHADE[mode]),
    LINK_MIN_CONTRAST
  )

  return applyThemeAlpha({
    "--primary": primary,
    "--primary-foreground": pickContrastVar(primary),
    "--ring": ring,
    "--sidebar-ring": ring,
    "--link": link,
    "--chart-1": primary,
    // A step deeper in both modes, as the presets' 500 → 600 pair, so a
    // two-series chart reads the same in light and dark.
    "--chart-2": mix(primary, DARK_SURFACE_COLOR, CHART_SPREAD[0]),
    "--chart-3": mix(primary, contrastTarget, CHART_SPREAD[1]),
    "--chart-4": mix(primary, contrastTarget, CHART_SPREAD[2]),
    "--chart-5": mix(primary, contrastTarget, CHART_SPREAD[3]),
  })
}

// Per-source-token blend recipe: how far to mix the user's color toward the
// mode "surface" (the same-mode neutral extreme) or its "contrast" (the
// opposite extreme). Mirrors the preset shade ramp — notably `secondary` sits
// a step between `card` and `muted` rather than collapsing onto `card`.
type SourceBlend = { toward: "surface" | "contrast"; ratio: number }

const CUSTOM_SOURCE_BLENDS = {
  light: {
    background: { toward: "surface", ratio: 0.94 },
    foreground: { toward: "contrast", ratio: 0.84 },
    card: { toward: "surface", ratio: 0.88 },
    "card-foreground": { toward: "contrast", ratio: 0.84 },
    secondary: { toward: "surface", ratio: 0.83 },
    muted: { toward: "surface", ratio: 0.78 },
    "muted-foreground": { toward: "contrast", ratio: 0.45 },
    input: { toward: "surface", ratio: 0.7 },
  },
  dark: {
    background: { toward: "surface", ratio: 0.9 },
    foreground: { toward: "contrast", ratio: 0.88 },
    card: { toward: "surface", ratio: 0.82 },
    "card-foreground": { toward: "contrast", ratio: 0.78 },
    secondary: { toward: "surface", ratio: 0.77 },
    muted: { toward: "surface", ratio: 0.72 },
    "muted-foreground": { toward: "contrast", ratio: 0.44 },
    input: { toward: "surface", ratio: 0.64 },
  },
} satisfies Record<
  ResolvedThemeMode,
  Record<Exclude<BaseSourceToken, "border">, SourceBlend>
>

// Fixed blend ratios collapse on light hues (a bright yellow is already near
// the white surface), so `input` keeps stepping off `muted` until it matches
// the separation a neutral preset gets (300 vs 200 at the checkbox's 90%).
const CUSTOM_INPUT_MIN_CONTRAST = 1.18
// Border sits two-thirds of the way from muted to input, as in the presets.
const BORDER_TOWARD_INPUT = 0.67

// Every surface is the picked color blended toward the page surface, so a
// color that already IS the surface (white in light, black in dark) collapses
// them all into one. Pull such a color toward the contrast end first, keeping
// its hue, until it stands this far off the surface (a bright yellow, ~1.5,
// is left as picked).
const CUSTOM_BASE_MIN_CONTRAST = 1.5

function surfaceAnchor(color: string, mode: ResolvedThemeMode): string {
  const surfaceTarget =
    mode === "light" ? LIGHT_SURFACE_COLOR : DARK_SURFACE_COLOR
  const contrastTarget =
    mode === "light" ? DARK_SURFACE_COLOR : LIGHT_SURFACE_COLOR
  return readableMix(
    color,
    contrastTarget,
    0,
    surfaceTarget,
    CUSTOM_BASE_MIN_CONTRAST
  )
}

export function buildCustomBaseTokens(
  picked: string,
  mode: ResolvedThemeMode
): Record<string, string> {
  const color = surfaceAnchor(picked, mode)
  const surfaceTarget =
    mode === "light" ? LIGHT_SURFACE_COLOR : DARK_SURFACE_COLOR
  const contrastTarget =
    mode === "light" ? DARK_SURFACE_COLOR : LIGHT_SURFACE_COLOR
  const blends = CUSTOM_SOURCE_BLENDS[mode]

  // Resolve every source token to a concrete hex, then let the shared graph
  // place the sources and copy each alias from the source it mirrors.
  const sources = {} as Record<BaseSourceToken, string>
  for (const token of Object.keys(blends) as Exclude<
    BaseSourceToken,
    "border"
  >[]) {
    const { toward, ratio } = blends[token]
    sources[token] = mix(
      color,
      toward === "surface" ? surfaceTarget : contrastTarget,
      ratio
    )
  }

  let inputRatio = blends.input.ratio
  while (
    inputRatio > 0.3 &&
    getContrastRatio(sources.input, sources.muted) < CUSTOM_INPUT_MIN_CONTRAST
  ) {
    inputRatio -= 0.02
    sources.input = mix(color, surfaceTarget, inputRatio)
  }
  // oklab, like the presets' color-mix, so the border lands at the same
  // perceptual point (an sRGB mix reads heavier on saturated hues).
  sources.border = `color-mix(in oklab, ${sources.muted}, ${sources.input} ${Math.round(BORDER_TOWARD_INPUT * 100)}%)`

  // Same readability rule as the presets: push muted text toward the contrast
  // end until it reads on `muted` (a saturated custom hue can fall short).
  let mutedTextRatio = blends["muted-foreground"].ratio
  while (
    mutedTextRatio < 0.95 &&
    getContrastRatio(sources["muted-foreground"], sources.muted) <
      MUTED_TEXT_MIN_CONTRAST
  ) {
    mutedTextRatio += 0.05
    sources["muted-foreground"] = mix(color, contrastTarget, mutedTextRatio)
  }

  // Errors stay red regardless of the picked color; only the shade adapts so
  // destructive text reads on this custom floor (same rule as presets).
  const destructive = paletteColor(
    DESTRUCTIVE_FAMILY,
    readableStatusShade(DESTRUCTIVE_FAMILY, sources.card, mode)
  )
  const status = Object.fromEntries(
    Object.entries(STATUS_FAMILIES).map(([role, family]) => [
      `--${role}`,
      paletteColor(family, readableStatusShade(family, sources.card, mode)),
    ])
  )

  return applyThemeAlpha({
    ...buildBaseTokens(
      (token) => sources[token],
      (target) => sources[target]
    ),
    "--destructive": destructive,
    "--destructive-foreground": pickContrastVar(destructive),
    ...status,
  })
}

function applyThemeAlpha(tokens: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(tokens).map(([name, color]) => {
      const alpha = THEME_COLOR_ALPHA_TOKENS.get(name)
      return [
        name,
        alpha
          ? `color-mix(in oklab, ${color} var(${alpha}), transparent)`
          : color,
      ]
    })
  )
}

// A custom base tints every surface, so the ring (hue from the accent) is
// re-checked against this base's own `muted`. Applied after the accent tokens
// by `applyThemeSettings`; the accent pass clears them again when the base stops
// being custom (both share the `--ring` names).
export function buildCustomBaseRingTokens(
  baseColor: string,
  accent: AccentFamily | null,
  accentColor: string | null,
  mode: ResolvedThemeMode
): Record<string, string> {
  const surfaceTarget =
    mode === "light" ? LIGHT_SURFACE_COLOR : DARK_SURFACE_COLOR
  const contrastTarget =
    mode === "light" ? DARK_SURFACE_COLOR : LIGHT_SURFACE_COLOR
  const anchor = surfaceAnchor(baseColor, mode)
  const against = mix(
    anchor,
    surfaceTarget,
    CUSTOM_SOURCE_BLENDS[mode].muted.ratio
  )

  // Same rule for both: the ring at focus contrast, the link at text contrast.
  const readable = (min: number) =>
    accent && !accentColor
      ? paletteColor(
          accent,
          readableShade(accent, RING_SHADE[mode], against, mode, min)
        )
      : readableMix(
          mix(accentColor ?? anchor, surfaceTarget, ACCENT_BLEND[mode]),
          contrastTarget,
          ACCENT_STEP,
          against,
          min
        )
  const ring = readable(RING_MIN_CONTRAST)

  return applyThemeAlpha({
    "--ring": ring,
    "--sidebar-ring": ring,
    "--link": readable(LINK_MIN_CONTRAST),
  })
}
