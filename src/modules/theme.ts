import { isTauri, platform } from "@/composables/usePlatform"
import type {
  AccentId,
  BaseId,
  EditorFontSizeId,
  EditorThemeId,
  FontId,
  SizeId,
  ThemeId,
} from "@/helpers/defaults"
import {
  defaultCustomAccentColor,
  defaultCustomBaseColor,
} from "@/helpers/defaults"
import { useThemeStore } from "@/stores/themeStore"
import {
  buildCustomAccentTokens,
  buildCustomBaseRingTokens,
  buildCustomBaseTokens,
  CUSTOM_ACCENT_TOKEN_NAMES,
  CUSTOM_BASE_TOKEN_NAMES,
  normalizeHexColor,
  type ResolvedThemeMode,
} from "@/utils/theme/customTheme"
import { ACCENT_FAMILIES, type AccentFamily } from "@/utils/theme/families"
import { setTheme } from "@tauri-apps/api/app"
import { storeToRefs } from "pinia"

export const { store, system, state } = useColorMode({
  attribute: "data-theme",
  storageKey: "theme",
  // `initTheme` keeps this in step with the theme store. Hearing other windows
  // directly would make each one save the change again as its own.
  listenToStorageChanges: false,
})

let hasInitializedTheme = false

export const initTheme = () => {
  if (hasInitializedTheme) return
  hasInitializedTheme = true

  const themeStore = useThemeStore()
  const { themeSettings } = storeToRefs(themeStore)

  watch(
    () => themeSettings.value.mode,
    (value) => {
      if (value && value !== store.value) {
        store.value = value
      }
    },
    { immediate: true, flush: "sync" }
  )

  watch(
    store,
    (value) => {
      if (value && value !== themeSettings.value.mode) {
        themeSettings.value.mode = value as ThemeId
      }
    },
    { flush: "sync" }
  )

  watch(
    [
      state,
      () => themeSettings.value.base,
      () => themeSettings.value.accent,
      () => themeSettings.value.font,
      () => themeSettings.value.size,
      () => themeSettings.value.customBaseColor,
      () => themeSettings.value.customAccentColor,
    ],
    ([
      resolvedTheme,
      base,
      accent,
      font,
      size,
      customBaseColor,
      customAccentColor,
    ]) => {
      applyThemeSettings(
        { base, accent, font, size, customBaseColor, customAccentColor },
        toResolvedThemeMode(resolvedTheme)
      )
    },
    { immediate: true, flush: "sync" }
  )

  watch(
    () => themeSettings.value.reducedMotion,
    (enabled) => {
      applyReducedMotion(enabled)
    },
    { immediate: true, flush: "sync" }
  )

  watch(
    () => themeSettings.value.pointerCursors,
    (enabled) => {
      document.documentElement.toggleAttribute("data-pointer-cursors", enabled)
    },
    { immediate: true, flush: "sync" }
  )

  // The macOS desktop app has the native Sidebar material behind the page
  // (lib.rs apply_vibrancy); index.css thins the web layers over it there.
  // Never changes at runtime, so no watcher.
  document.documentElement.toggleAttribute(
    "data-vibrancy",
    isTauri.value && platform.value === "macos"
  )

  // Appearance → Disable translucency. index.css paints an opaque base under
  // the whole page for `data-opaque`, covering the native vibrancy/Mica.
  watch(
    () => themeSettings.value.translucentSidebar,
    (translucent) => {
      document.documentElement.toggleAttribute("data-opaque", !translucent)
    },
    { immediate: true, flush: "sync" }
  )

  if (isTauri.value) {
    watch(
      store,
      (value) => {
        void syncTauriTheme(value)
      },
      { immediate: true, flush: "sync" }
    )
  }
}

interface ThemeSettingsSnapshot {
  base: BaseId
  accent: AccentId
  font: FontId
  size: SizeId
  customBaseColor: string
  customAccentColor: string
}

// Writes base/accent/font/size attributes + custom-color tokens onto <html>.
function applyThemeSettings(
  settings: ThemeSettingsSnapshot,
  mode: ResolvedThemeMode
) {
  const { base, accent, font, size, customBaseColor, customAccentColor } =
    settings

  applyThemeAttributes({ base, accent, font, size })

  const baseSourceColor = getCustomBaseSourceColor(
    base,
    accent,
    customBaseColor,
    customAccentColor
  )
  const accentSourceColor = getCustomAccentSourceColor(
    base,
    accent,
    customBaseColor,
    customAccentColor
  )

  applyManagedThemeTokens(
    CUSTOM_BASE_TOKEN_NAMES,
    baseSourceColor ? buildCustomBaseTokens(baseSourceColor, mode) : null
  )
  applyManagedThemeTokens(
    CUSTOM_ACCENT_TOKEN_NAMES,
    accentSourceColor ? buildCustomAccentTokens(accentSourceColor, mode) : null
  )

  // After the accent pass (which owns and clears `--ring`): a custom base
  // re-derives the ring so it reads on its tinted surface.
  if (baseSourceColor) {
    const ringTokens = buildCustomBaseRingTokens(
      baseSourceColor,
      isAccentFamily(accent) ? accent : null,
      accentSourceColor,
      mode
    )
    for (const [name, value] of Object.entries(ringTokens)) {
      document.documentElement.style.setProperty(name, value)
    }
  }
}

function isAccentFamily(value: AccentId): value is AccentFamily {
  return (ACCENT_FAMILIES as readonly string[]).includes(value)
}

// Mirrors the `prefers-reduced-motion` opt-out as a user-controlled toggle.
// `data-reduced-motion` on <html> is matched by a global kill-switch in
// `src/styles/index.css`. We add/remove the attribute (rather than set
// "false") so the CSS can use a bare `[data-reduced-motion]` presence
// selector. `flush: "sync"` above sets it before first paint to avoid a
// flash of motion on load.
function applyReducedMotion(enabled: boolean) {
  const root = document.documentElement

  if (enabled) {
    root.setAttribute("data-reduced-motion", "")
  } else {
    root.removeAttribute("data-reduced-motion")
  }
}

function applyManagedThemeTokens(
  tokenNames: readonly string[],
  tokens: Record<string, string> | null
) {
  const root = document.documentElement

  for (const tokenName of tokenNames) {
    if (tokens) {
      root.style.setProperty(tokenName, tokens[tokenName] ?? "")
      continue
    }

    root.style.removeProperty(tokenName)
  }
}

function applyThemeAttributes(attributes: Record<string, string>) {
  const root = document.documentElement

  for (const [name, value] of Object.entries(attributes)) {
    const attributeName = `data-${name}`

    if (root.getAttribute(attributeName) !== value) {
      root.setAttribute(attributeName, value)
    }
  }
}

function toResolvedThemeMode(value: string): ResolvedThemeMode {
  return value === "dark" ? "dark" : "light"
}

async function syncTauriTheme(value: string) {
  switch (value) {
    case "light":
      await setTheme("light")
      return
    case "dark":
      await setTheme("dark")
      return
    case "auto":
    default:
      await setTheme(null)
  }
}

function getCustomBaseSourceColor(
  selectedBase: BaseId,
  selectedAccent: AccentId,
  selectedCustomBaseColor: string,
  selectedCustomAccentColor: string
): string | null {
  if (selectedBase === "custom") {
    return normalizeHexColor(selectedCustomBaseColor, defaultCustomBaseColor)
  }

  if (selectedBase === "accent" && selectedAccent === "custom") {
    return normalizeHexColor(
      selectedCustomAccentColor,
      defaultCustomAccentColor
    )
  }

  return null
}

function getCustomAccentSourceColor(
  selectedBase: BaseId,
  selectedAccent: AccentId,
  selectedCustomBaseColor: string,
  selectedCustomAccentColor: string
): string | null {
  if (selectedAccent === "custom") {
    return normalizeHexColor(
      selectedCustomAccentColor,
      defaultCustomAccentColor
    )
  }

  if (selectedAccent === "base" && selectedBase === "custom") {
    return normalizeHexColor(selectedCustomBaseColor, defaultCustomBaseColor)
  }

  return null
}

export const accent = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.accent
  },
  set: (value: AccentId) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.accent = value
  },
})

export const base = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.base
  },
  set: (value: BaseId) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.base = value
  },
})

export const font = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.font
  },
  set: (value: FontId) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.font = value
  },
})

export const size = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.size
  },
  set: (value: SizeId) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.size = value
  },
})

export const editorTheme = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.editorTheme
  },
  set: (value: EditorThemeId) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.editorTheme = value
  },
})

export const editorFontSize = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.editorFontSize
  },
  set: (value: EditorFontSizeId) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.editorFontSize = value
  },
})

export const customBaseColor = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.customBaseColor
  },
  set: (value: string) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.customBaseColor = normalizeHexColor(
      value,
      defaultCustomBaseColor
    )
  },
})

export const customAccentColor = computed({
  get: () => {
    const themeStore = useThemeStore()
    return themeStore.themeSettings.customAccentColor
  },
  set: (value: string) => {
    const themeStore = useThemeStore()
    themeStore.themeSettings.customAccentColor = normalizeHexColor(
      value,
      defaultCustomAccentColor
    )
  },
})
