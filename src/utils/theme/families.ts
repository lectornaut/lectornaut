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
// Focus-ring starting shade per mode; `readableShade` steps it outward until
// it clears RING_MIN_CONTRAST on the surface it lands on.
export const RING_SHADE = { light: 400, dark: 600 } as const

// Neutral `muted` (hover row) shade: the surface a preset accent's ring is
// checked against, since every preset base floor is near-neutral. Both are half
// steps (150 = 100/200 midpoint, 850 = 800/900): a full step lighter collides
// with `secondary` and vanishes on `card`, the full shade reads heavy.
export const NEUTRAL_MUTED_SHADE = { light: 150, dark: 850 } as const

// Light 700, not 600: destructive text sits on its own 10% tint
// (`text-destructive` on `bg-destructive/10`), which 600 can't clear at AA.
export const DESTRUCTIVE_SHADE = { light: 700, dark: 400 } as const

// `var(--color-<family>-<shade>)` — a Tailwind palette CSS variable. Pure
// string builder, safe to call from build-time and runtime alike. A half step
// (150, 250, ...) is the oklab midpoint of its two neighbours.
export function paletteVar(family: string, shade: number): string {
  if (shade % 100 === 50 && shade > 50 && shade < 950) {
    return `color-mix(in oklab, var(--color-${family}-${shade - 50}), var(--color-${family}-${shade + 50}))`
  }
  return `var(--color-${family}-${shade})`
}
