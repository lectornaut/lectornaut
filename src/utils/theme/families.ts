// Single source of truth for the theme's color *families* — the palette names
// behind the base/accent pickers, the synthetic picker sentinels, and the
// neutral "anchor" both theme renderers measure against.
//
// Kept dependency-free ON PURPOSE. Four very different consumers import from
// here, and none of them should re-declare a family list again:
//   - the build-time CSS generator (`src/plugins/theme/themeGenerator.ts`),
//     which runs inside the Vite config before the `@/` alias exists, so it
//     imports this file by relative path;
//   - the runtime token math (`src/utils/theme/tokens.ts`);
//   - the settings Zod schema (`src/schemas/settings.ts`), which deliberately
//     avoids `@/helpers/defaults` because of its `@/data/icons` graph — this
//     leaf has no such cost;
//   - the icon-decorated UI lists (`src/helpers/defaults.ts`).
//
// Adding a palette = one edit, here.

export const BASE_FAMILIES = [
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
  "taupe",
  "mauve",
  "mist",
  "olive",
] as const

export const ACCENT_FAMILIES = [
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const

export type BaseFamily = (typeof BASE_FAMILIES)[number]
export type AccentFamily = (typeof ACCENT_FAMILIES)[number]

// Synthetic picker options that are NOT palette families:
//   - `accent`/`base` cross-reference the other axis' resolved color
//   - `custom` is a user-picked hex
// They appear on the picker enums but never reach `paletteVar`.
export const BASE_SENTINELS = ["accent", "custom"] as const
export const ACCENT_SENTINELS = ["base", "custom"] as const

// The full id sets backing the picker enums (families + sentinels), in display
// order. These feed both the `z.enum` schema and the `BaseId`/`AccentId` types.
export const BASE_IDS = [...BASE_FAMILIES, ...BASE_SENTINELS] as const
export const ACCENT_IDS = [...ACCENT_FAMILIES, ...ACCENT_SENTINELS] as const

export type BaseId = (typeof BASE_IDS)[number]
export type AccentId = (typeof ACCENT_IDS)[number]

// The neutral anchor: the default base family AND the palette whose light/dark
// extremes act as the "surface" every theme blends toward and picks contrast
// against. One fact, read by both renderers and the default-color seeds.
export const ANCHOR_FAMILY = "neutral" satisfies BaseFamily
export const LIGHT_SURFACE_SHADE = 50
export const DARK_SURFACE_SHADE = 950

// Errors are always red, whatever the accent: a teal accent must not paint
// delete buttons teal. Starting shades: red-700 light (shadcn's 600 can't
// clear AA on its own tint), the softer red-400 dark.
export const DESTRUCTIVE_FAMILY = "red" satisfies AccentFamily
// The other status roles follow the same rule: fixed hues, never the accent,
// so "saved" is green and "careful" is amber on every theme. Named by job
// (`text-success`), not by swatch (`text-green-600`).
export const STATUS_FAMILIES = {
  success: "green",
  warning: "amber",
  info: "blue",
} as const satisfies Record<string, AccentFamily>
// Focus-ring starting shade per mode; `readableShade` steps it outward until
// it clears RING_MIN_CONTRAST on the surface it lands on.
export const RING_SHADE = { light: 400, dark: 600 } as const

// Neutral `muted` (hover row) shade: the surface a preset accent's ring is
// checked against, since every preset base floor is near-neutral. Both sit
// between palette stops: light 150 is ~0.06 L off white, dark 890 is ~0.07 off
// the 950 floor (dark steps run ~1.25x light so they read the same).
export const NEUTRAL_MUTED_SHADE = { light: 150, dark: 890 } as const

// Light 700, not 600: status text sits on its own 10% tint
// (`text-destructive` on `bg-destructive/10`), which 600 can't clear at AA.
// Shared by every status hue as its starting shade.
export const STATUS_SHADE = { light: 700, dark: 400 } as const

// Tailwind's palette stops. A shade between two of them (75, 150, 925, ...)
// is interpolated: Tailwind's steps are uneven (50→100 moves ~0.025 L, 950→900
// ~0.07), so mirrored light/dark surfaces need in-between shades.
const PALETTE_STOPS = [
  50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950,
] as const

// Neighbouring stops and how far `shade` sits toward `hi` (0..1), or null for
// an exact stop.
export function paletteBetween(
  shade: number
): { lo: number; hi: number; weight: number } | null {
  if ((PALETTE_STOPS as readonly number[]).includes(shade)) return null
  const hi = PALETTE_STOPS.find((stop) => stop > shade)
  const lo = [...PALETTE_STOPS].reverse().find((stop) => stop < shade)
  if (hi === undefined || lo === undefined) {
    throw new Error(`Shade ${shade} is outside the palette`)
  }
  return { lo, hi, weight: (shade - lo) / (hi - lo) }
}

// `var(--color-<family>-<shade>)` — a Tailwind palette CSS variable. Pure
// string builder, safe to call from build-time and runtime alike. An
// in-between shade is an oklab mix of its two neighbouring stops.
export function paletteVar(family: string, shade: number): string {
  const between = paletteBetween(shade)
  if (!between) return `var(--color-${family}-${shade})`
  const { lo, hi, weight } = between
  const hiPart = weight === 0.5 ? "" : ` ${Math.round(weight * 100)}%`
  return `color-mix(in oklab, var(--color-${family}-${lo}), var(--color-${family}-${hi})${hiPart})`
}
