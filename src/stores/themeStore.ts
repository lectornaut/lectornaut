import {
  assignValues,
  readValues,
  useSyncedRecord,
  type SyncedValues,
} from "@/composables/useSyncedRecord"
import type { ThemeId } from "@/helpers/defaults"
/**
 * Theme Store
 * ===========
 *
 * Owns the per-user appearance/theme settings: color mode, base/accent palettes
 * (incl. custom hex), font, size, language, editor theme + font size, and the
 * translucent-sidebar and reduced-motion flags, chat window mode, and left
 * and right dock visibility. Left dock pinning and open/closed state are
 * separate so collapsing notifications does not unpin them.
 * Exposed as a single `reactive()` `themeSettings` bundle that consumers read
 * AND write two-way (notably
 * `modules/theme.ts`, which mirrors it into the live CSS / `useColorMode` state).
 *
 * Each field is a `useStorage` ref (localStorage-instant, offline-safe) kept in
 * step with the per-user `users/{uid}/settings/themes` document, field by field,
 * by `useSyncedRecord`, docks included. Two normalize watches clamp custom hex
 * colors; one guard watch breaks the cyclic base⇄accent combo.
 *
 * This is the residue of the former `settingsStore` "user settings" monolith
 * after phases 1-3 peeled off shortcuts / notifications / preferences — phase 4
 * renamed it to its true single concern. The `settings.theme*` source strings
 * and `toSettingsThemeDoc` / `SettingsThemeDoc` names are kept deliberately:
 * they describe the `settings/themes` Firestore doc, not the store.
 */

import type {
  AccentId,
  BaseId,
  EditorFontSizeId,
  EditorThemeId,
  FontId,
  LanguageId,
  SizeId,
} from "@/helpers/defaults"
import {
  defaultAccent,
  defaultBase,
  defaultCustomAccentColor,
  defaultCustomBaseColor,
  defaultEditorFontSize,
  defaultEditorTheme,
  defaultFont,
  defaultLanguage,
  defaultPointerCursors,
  defaultReducedMotion,
  defaultSize,
  defaultTheme,
  defaultTranslucentSidebar,
} from "@/helpers/defaults"
import { firestore } from "@/modules/firebase"
import { parseSafe } from "@/schemas/_utils"
import { settingsThemeDocSchema } from "@/schemas/settings"
import type {
  ChatWindowMode,
  NavigationLayout,
  SettingsThemeDoc,
} from "@/types/settings"
import { useDocumentQuery } from "@/utils/firebase/firebase-query"
import { safeSetDocument as safeSetDoc } from "@/utils/firebase/firebase-sync-engine"
import { normalizeHexColor } from "@/utils/theme/customTheme"
import { useStorage, type RemovableRef } from "@vueuse/core"
import { collection, doc } from "firebase/firestore"
import { defineStore } from "pinia"
import { useCurrentUser } from "vuefire"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

// Validate incoming theme docs against the Zod schema instead of an unchecked
// `as` cast. `isRecord` guards first so a missing/empty doc returns null
// silently (absence isn't a violation); a present-but-malformed doc is caught
// by `parseSafe` — loud in dev, zero-overhead pass-through in prod. This stops
// an invalid mode/base/font from round-tripping back out to `useStorage`.
const toSettingsThemeDoc = (value: unknown): SettingsThemeDoc | null =>
  isRecord(value)
    ? parseSafe(settingsThemeDocSchema, value, "settings.theme")
    : null

export const useThemeStore = defineStore("theme", () => {
  const user = useCurrentUser()

  // Another window's change arrives through the account's saved settings, not
  // straight from localStorage: this window would save it again as its own.
  const stored = <T extends string | boolean>(
    key: string,
    initial: T
  ): RemovableRef<T> =>
    useStorage<T>(key, initial, undefined, { listenToStorageChanges: false })
  const mode = stored<ThemeId>("theme", defaultTheme)
  const base = stored<BaseId>("base", defaultBase)
  const accent = stored<AccentId>("accent", defaultAccent)
  const customBaseColor = stored<string>(
    "customBaseColor",
    defaultCustomBaseColor
  )
  const customAccentColor = stored<string>(
    "customAccentColor",
    defaultCustomAccentColor
  )
  const font = stored<FontId>("font", defaultFont)
  const size = stored<SizeId>("size", defaultSize)
  const language = stored<LanguageId>("language", defaultLanguage)
  const editorTheme = stored<EditorThemeId>("editorTheme", defaultEditorTheme)
  const editorFontSize = stored<EditorFontSizeId>(
    "editorFontSize",
    defaultEditorFontSize
  )
  const translucentSidebar = stored<boolean>(
    "translucentSidebar",
    defaultTranslucentSidebar
  )
  const reducedMotion = stored<boolean>("reducedMotion", defaultReducedMotion)
  const pointerCursors = stored<boolean>(
    "pointerCursors",
    defaultPointerCursors
  )
  const chatWindowMode = stored<ChatWindowMode>("chatWindowMode", "floating")
  const leftDockPinned = stored<boolean>("leftDockPinned", false)
  const navigationLayout = stored<NavigationLayout>(
    "navigationLayout",
    "vertical"
  )
  const leftDockOpen = stored<boolean>("leftDockOpen", true)
  const rightDockOpen = stored<boolean>("rightDockOpen", false)
  const rightDockPinned = computed({
    get: () => chatWindowMode.value === "sidebar",
    set: (pinned: boolean) => {
      chatWindowMode.value = pinned ? "sidebar" : "floating"
    },
  })

  const themeSettings = reactive({
    mode,
    base,
    accent,
    customBaseColor,
    customAccentColor,
    font,
    size,
    language,
    editorTheme,
    editorFontSize,
    translucentSidebar,
    reducedMotion,
    pointerCursors,
    navigationLayout,
    leftDockPinned,
    leftDockOpen,
    rightDockPinned,
    rightDockOpen,
  })

  const themeDocRef = computed(() => {
    if (!user.value?.uid) return null
    return doc(
      collection(
        doc(collection(firestore, "users"), user.value.uid),
        "settings"
      ),
      "themes"
    )
  })

  const { data: themeDocData, isLoading: themePending } =
    useDocumentQuery(themeDocRef)

  const fields = {
    mode,
    base,
    accent,
    customBaseColor,
    customAccentColor,
    font,
    size,
    language,
    editorTheme,
    editorFontSize,
    translucentSidebar,
    reducedMotion,
    pointerCursors,
    navigationLayout,
    chatWindowMode,
    leftDockPinned,
    leftDockOpen,
    rightDockOpen,
  }

  useSyncedRecord({
    name: "theme",
    local: computed({
      get: () => readValues(fields),
      set: (values) => assignValues(fields, values),
    }),
    defaults: {
      mode: defaultTheme,
      base: defaultBase,
      accent: defaultAccent,
      customBaseColor: defaultCustomBaseColor,
      customAccentColor: defaultCustomAccentColor,
      font: defaultFont,
      size: defaultSize,
      language: defaultLanguage,
      editorTheme: defaultEditorTheme,
      editorFontSize: defaultEditorFontSize,
      translucentSidebar: defaultTranslucentSidebar,
      reducedMotion: defaultReducedMotion,
      pointerCursors: defaultPointerCursors,
      navigationLayout: "vertical",
      chatWindowMode: "floating",
      leftDockPinned: false,
      leftDockOpen: true,
      rightDockOpen: false,
    },
    saved: () => {
      if (themeDocData.value === undefined) return undefined
      const themeDoc = toSettingsThemeDoc(themeDocData.value)
      if (!themeDoc) return null
      const values: SyncedValues = { ...themeDoc }
      if (themeDoc.customBaseColor !== undefined) {
        values.customBaseColor = normalizeHexColor(
          themeDoc.customBaseColor,
          defaultCustomBaseColor
        )
      }
      if (themeDoc.customAccentColor !== undefined) {
        values.customAccentColor = normalizeHexColor(
          themeDoc.customAccentColor,
          defaultCustomAccentColor
        )
      }
      return values
    },
    canWrite: () => themeDocRef.value !== null,
    write: (changed) =>
      safeSetDoc(themeDocRef.value, changed, "settings.themes.persist"),
    source: "settings.themes.persist",
  })

  watch(
    customBaseColor,
    (value) => {
      const normalized = normalizeHexColor(value, defaultCustomBaseColor)
      if (normalized !== value) customBaseColor.value = normalized
    },
    { immediate: true }
  )

  watch(
    customAccentColor,
    (value) => {
      const normalized = normalizeHexColor(value, defaultCustomAccentColor)
      if (normalized !== value) customAccentColor.value = normalized
    },
    { immediate: true }
  )

  // Prevent cyclic "accent<->base" combinations that cannot resolve a palette.
  watch(
    [base, accent],
    ([nextBase, nextAccent], previousPair) => {
      if (nextBase !== "accent" || nextAccent !== "base") return

      const [prevBase, prevAccent] = previousPair ?? []
      const safePrevBase: BaseId =
        prevBase && prevBase !== "accent" ? prevBase : defaultBase
      const safePrevAccent: AccentId =
        prevAccent && prevAccent !== "base" ? prevAccent : defaultAccent

      if (prevAccent === "base" && prevBase !== "accent") {
        base.value = safePrevBase
        return
      }

      if (prevBase === "accent" && prevAccent !== "base") {
        accent.value = safePrevAccent
        return
      }

      base.value = safePrevBase
      accent.value = safePrevAccent
    },
    { immediate: true }
  )

  const isThemeLoading = computed(() => themePending.value)

  return {
    themeSettings,
    isThemeLoading,
  }
})
