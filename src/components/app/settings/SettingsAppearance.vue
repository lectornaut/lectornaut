<script lang="ts" setup>
import type { ThemeId } from "@/helpers/defaults"
import type {
  AccentId,
  BaseId,
  ColorSwatch,
  EditorFontSizeId,
  EditorThemeId,
  FontId,
  LanguageId,
  SizeId,
} from "@/helpers/defaults"
import {
  accents,
  bases,
  defaultCustomAccentColor,
  defaultCustomBaseColor,
  dockIcons,
  editorFontSizes,
  editorThemes,
  fonts,
  languages,
  sizes,
  themes,
} from "@/helpers/defaults"
import { isTauri, platform } from "@/composables/usePlatform"
import { state as resolvedTheme } from "@/modules/theme"
import { useAppPreferencesStore } from "@/stores/appPreferencesStore"
import { useThemeStore } from "@/stores/themeStore"
import { useUiPreferencesStore } from "@/stores/uiPreferencesStore"
import type { ChatWindowMode } from "@/types/settings"
import { normalizeHexColor } from "@/utils/theme/customTheme"
import { storeToRefs } from "pinia"
import { TOAST_DURATION, toast } from "@/helpers/toast"

const { t } = useI18n()

const themeStore = useThemeStore()
const { themeSettings } = storeToRefs(themeStore)
const { dockIcon, nativeFontSmoothing } = storeToRefs(useAppPreferencesStore())
// Same switches as the sidebar's right-click "Sidebar layout" menu.
const { sidebarPinned, sidebarExpanded } = storeToRefs(useUiPreferencesStore())
const selectedSidebarView = computed({
  get: () => (sidebarExpanded.value ? "expanded" : "collapsed"),
  set: (value: "expanded" | "collapsed") => {
    sidebarExpanded.value = value === "expanded"
  },
})

const selectedTheme = computed({
  get: () => themeSettings.value.mode,
  set: (value: ThemeId) => {
    themeSettings.value.mode = value
  },
})

const selectedEditorTheme = computed({
  get: () => themeSettings.value.editorTheme,
  set: (value: EditorThemeId) => {
    themeSettings.value.editorTheme = value
  },
})

const selectedEditorFontSize = computed({
  get: () => themeSettings.value.editorFontSize,
  set: (value: EditorFontSizeId) => {
    themeSettings.value.editorFontSize = value
  },
})

const selectedBase = computed({
  get: () => themeSettings.value.base,
  set: (value: BaseId) => {
    themeSettings.value.base = value
  },
})

const selectedAccent = computed({
  get: () => themeSettings.value.accent,
  set: (value: AccentId) => {
    themeSettings.value.accent = value
  },
})

const selectedLanguage = computed({
  get: () => themeSettings.value.language,
  set: (value: LanguageId) => {
    themeSettings.value.language = value
  },
})

const selectedCustomBaseColor = computed({
  get: () => themeSettings.value.customBaseColor,
  set: (value: string) => {
    themeSettings.value.customBaseColor = normalizeHexColor(
      value,
      defaultCustomBaseColor
    )
  },
})

const selectedCustomAccentColor = computed({
  get: () => themeSettings.value.customAccentColor,
  set: (value: string) => {
    themeSettings.value.customAccentColor = normalizeHexColor(
      value,
      defaultCustomAccentColor
    )
  },
})

const selectedFont = computed({
  get: () => themeSettings.value.font,
  set: (value: FontId) => {
    themeSettings.value.font = value
  },
})

const selectedSize = computed({
  get: () => themeSettings.value.size,
  set: (value: SizeId) => {
    themeSettings.value.size = value
  },
})

const selectedDisableTranslucency = computed({
  get: () => !themeSettings.value.translucentSidebar,
  set: (value: boolean) => {
    themeSettings.value.translucentSidebar = !value
  },
})

const selectedReducedMotion = computed({
  get: () => themeSettings.value.reducedMotion,
  set: (value: boolean) => {
    themeSettings.value.reducedMotion = value
  },
})

const selectedPointerCursors = computed({
  get: () => themeSettings.value.pointerCursors,
  set: (value: boolean) => {
    themeSettings.value.pointerCursors = value
  },
})

const selectedChatWindowMode = computed({
  get: () => (themeSettings.value.rightDockPinned ? "sidebar" : "floating"),
  set: (value: ChatWindowMode) => {
    themeSettings.value.rightDockPinned = value === "sidebar"
  },
})

const selectedNotificationsMode = computed<"popover" | "sidebar">({
  get: () => (themeSettings.value.leftDockPinned ? "sidebar" : "popover"),
  set: (value) => {
    if (value === "sidebar") themeSettings.value.leftDockOpen = false
    themeSettings.value.leftDockPinned = value === "sidebar"
  },
})

// Boolean prefs persist immediately (no unsaved bar) — confirm with a toast.
const handleToggleDisableTranslucency = (value: unknown) => {
  selectedDisableTranslucency.value = value === true
  toast.success(t("settings.appearance.updateSuccess"), {
    duration: TOAST_DURATION.short,
  })
}

const handleToggleReducedMotion = (value: unknown) => {
  selectedReducedMotion.value = value === true
  toast.success(t("settings.appearance.updateSuccess"), {
    duration: TOAST_DURATION.short,
  })
}

const handleToggleFontSmoothing = (value: unknown) => {
  nativeFontSmoothing.value = value === true
  toast.success(t("settings.appearance.updateSuccess"), {
    duration: TOAST_DURATION.short,
  })
}

const handleToggleSidebarPinned = (value: unknown) => {
  sidebarPinned.value = value === true
  toast.success(t("settings.appearance.updateSuccess"), {
    duration: TOAST_DURATION.short,
  })
}

const handleTogglePointerCursors = (value: unknown) => {
  selectedPointerCursors.value = value === true
  toast.success(t("settings.appearance.updateSuccess"), {
    duration: TOAST_DURATION.short,
  })
}

const groupedBaseOptions = bases.filter(
  (color) => color.id === "accent" || color.id === "custom"
)
const baseOptions = bases.filter(
  (color) => color.id !== "accent" && color.id !== "custom"
)

const groupedAccentOptions = accents.filter(
  (color) => color.id === "base" || color.id === "custom"
)
const accentOptions = accents.filter(
  (color) => color.id !== "base" && color.id !== "custom"
)

const isAccentBaseSelected = computed(() => selectedAccent.value === "base")
const isBaseAccentSelected = computed(() => selectedBase.value === "accent")

// Paint each swatch dot from the option's CSS-var color; `custom` uses the
// live picked color. Inline style (not a `bg-*` class) so dynamically-listed
// palette colors don't depend on Tailwind's static class scanning.
const baseSwatchStyle = (option: ColorSwatch<BaseId>) => ({
  backgroundColor:
    option.id === "custom" ? selectedCustomBaseColor.value : option.swatch,
})

const accentSwatchStyle = (option: ColorSwatch<AccentId>) => ({
  backgroundColor:
    option.id === "custom" ? selectedCustomAccentColor.value : option.swatch,
})
</script>

<template>
  <div class="p-6">
    <FieldGroup>
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel>
              {{ t("settings.appearance.customization.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.customization.description") }}
            </FieldDescription>
          </FieldContent>
        </Field>
      </FieldSet>
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="theme">{{
              t("settings.preferences.theme.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.theme.description") }}
            </FieldDescription>
          </FieldContent>
          <Select id="theme" v-model="selectedTheme">
            <SelectTrigger>
              <SelectValue
                :placeholder="t('settings.preferences.theme.placeholder')"
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="mode in themes"
                  :key="mode.id"
                  :value="mode.id"
                >
                  <Component :is="mode.icon" />
                  {{ mode.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="base">
              {{ t("settings.preferences.base.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.base.description") }}
            </FieldDescription>
          </FieldContent>
          <div class="flex items-center gap-2">
            <input
              v-if="selectedBase === 'custom'"
              id="custom-base-color"
              v-model="selectedCustomBaseColor"
              type="color"
              class="bg-background size-control rounded-control aspect-square cursor-pointer appearance-none border p-[calc((var(--spacing-control)-2px)/2-var(--spacing)*1.5)]"
            />
            <Select id="base" v-model="selectedBase">
              <SelectTrigger>
                <SelectValue
                  :placeholder="t('settings.preferences.base.placeholder')"
                />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem
                    v-for="color in baseOptions"
                    :key="color.id"
                    :value="color.id"
                  >
                    <span
                      class="size-3 rounded-full"
                      :style="baseSwatchStyle(color)"
                    />
                    {{ color.name }}
                  </SelectItem>
                </SelectGroup>
                <SelectSeparator
                  v-if="groupedBaseOptions.length > 0 && baseOptions.length > 0"
                />
                <SelectGroup v-if="groupedBaseOptions.length > 0">
                  <SelectItem
                    v-for="color in groupedBaseOptions"
                    :key="color.id"
                    :value="color.id"
                    :disabled="color.id === 'accent' && isAccentBaseSelected"
                  >
                    <span
                      class="size-3 rounded-full"
                      :style="baseSwatchStyle(color)"
                    />
                    {{ color.name }}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="accent">{{
              t("settings.preferences.accent.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.accent.description") }}
            </FieldDescription>
          </FieldContent>
          <div class="flex items-center gap-2">
            <input
              v-if="selectedAccent === 'custom'"
              id="custom-accent-color"
              v-model="selectedCustomAccentColor"
              type="color"
              class="bg-background size-control rounded-control aspect-square cursor-pointer appearance-none border p-[calc((var(--spacing-control)-2px)/2-var(--spacing)*1.5)]"
            />
            <Select id="accent" v-model="selectedAccent">
              <SelectTrigger>
                <SelectValue
                  :placeholder="t('settings.preferences.accent.placeholder')"
                />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup v-if="groupedAccentOptions.length > 0">
                  <SelectItem
                    v-for="color in groupedAccentOptions"
                    :key="color.id"
                    :value="color.id"
                    :disabled="color.id === 'base' && isBaseAccentSelected"
                  >
                    <span
                      class="size-3 rounded-full"
                      :style="accentSwatchStyle(color)"
                    />
                    {{ color.name }}
                  </SelectItem>
                </SelectGroup>
                <SelectSeparator
                  v-if="
                    groupedAccentOptions.length > 0 && accentOptions.length > 0
                  "
                />
                <SelectGroup>
                  <SelectItem
                    v-for="color in accentOptions"
                    :key="color.id"
                    :value="color.id"
                  >
                    <span
                      class="size-3 rounded-full"
                      :style="accentSwatchStyle(color)"
                    />
                    {{ color.name }}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="editor-theme">{{
              t("settings.preferences.editorTheme.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.editorTheme.description") }}
            </FieldDescription>
          </FieldContent>
          <Select id="editor-theme" v-model="selectedEditorTheme">
            <SelectTrigger>
              <SelectValue
                :placeholder="t('settings.preferences.editorTheme.placeholder')"
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="theme in editorThemes"
                  :key="theme.id"
                  :value="theme.id"
                >
                  <span
                    class="size-3 rounded-full"
                    :style="{ backgroundColor: theme.swatch[resolvedTheme] }"
                  />
                  {{ theme.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="editor-font-size">{{
              t("settings.preferences.editorFontSize.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.editorFontSize.description") }}
            </FieldDescription>
          </FieldContent>
          <Select id="editor-font-size" v-model="selectedEditorFontSize">
            <SelectTrigger>
              <SelectValue
                :placeholder="
                  t('settings.preferences.editorFontSize.placeholder')
                "
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="fontSize in editorFontSizes"
                  :key="fontSize.id"
                  :value="fontSize.id"
                >
                  <Component :is="fontSize.icon" />
                  <span :class="fontSize.style">
                    {{ fontSize.name }}
                  </span>
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="font">{{
              t("settings.preferences.font.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.font.description") }}
            </FieldDescription>
          </FieldContent>
          <Select id="font" v-model="selectedFont">
            <SelectTrigger>
              <SelectValue
                :placeholder="t('settings.preferences.font.placeholder')"
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="family in fonts"
                  :key="family.id"
                  :value="family.id"
                >
                  <Component :is="family.icon" />
                  <span :class="family.style">
                    {{ family.name }}
                  </span>
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="text-size">{{
              t("settings.preferences.text.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.text.description") }}
            </FieldDescription>
          </FieldContent>
          <Select id="text-size" v-model="selectedSize">
            <SelectTrigger>
              <SelectValue
                :placeholder="t('settings.preferences.text.placeholder')"
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="scale in sizes"
                  :key="scale.id"
                  :value="scale.id"
                >
                  <Component :is="scale.icon" />
                  <span :class="scale.style">
                    {{ scale.name }}
                  </span>
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field v-if="isTauri && platform === 'macos'" orientation="horizontal">
          <FieldContent>
            <FieldLabel for="font-smoothing">
              {{ t("settings.appearance.fontSmoothing.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.fontSmoothing.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="font-smoothing"
            :model-value="nativeFontSmoothing"
            @update:model-value="handleToggleFontSmoothing"
          />
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="disable-translucency">
              {{ t("settings.appearance.translucentSidebar.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.translucentSidebar.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="disable-translucency"
            :model-value="selectedDisableTranslucency"
            @update:model-value="handleToggleDisableTranslucency"
          />
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="reduced-motion">
              {{ t("settings.appearance.reducedMotion.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.reducedMotion.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="reduced-motion"
            :model-value="selectedReducedMotion"
            @update:model-value="handleToggleReducedMotion"
          />
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="pointer-cursors">
              {{ t("settings.appearance.pointerCursors.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.pointerCursors.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="pointer-cursors"
            :model-value="selectedPointerCursors"
            @update:model-value="handleTogglePointerCursors"
          />
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="sidebar-view">
              {{ t("settings.appearance.sidebarView.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.sidebarView.description") }}
            </FieldDescription>
          </FieldContent>
          <Select v-model="selectedSidebarView">
            <SelectTrigger id="sidebar-view">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="expanded">
                  {{ t("settings.sidebarRail.iconsAndText") }}
                </SelectItem>
                <SelectItem value="collapsed">
                  {{ t("settings.sidebarRail.iconsOnly") }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="navigation-layout">
              {{ t("settings.appearance.navigationLayout.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.navigationLayout.description") }}
            </FieldDescription>
          </FieldContent>
          <Select v-model="themeSettings.navigationLayout">
            <SelectTrigger id="navigation-layout">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="horizontal">
                  {{ t("settings.appearance.navigationLayout.horizontal") }}
                </SelectItem>
                <SelectItem value="vertical">
                  {{ t("settings.appearance.navigationLayout.vertical") }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="sidebar-pinned">
              {{ t("settings.appearance.sidebarPinned.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.sidebarPinned.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="sidebar-pinned"
            :model-value="sidebarPinned"
            @update:model-value="handleToggleSidebarPinned"
          />
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="notifications-mode">
              {{ t("settings.appearance.notificationsMode.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.notificationsMode.description") }}
            </FieldDescription>
          </FieldContent>
          <Select v-model="selectedNotificationsMode">
            <SelectTrigger id="notifications-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="popover">
                  {{ t("settings.appearance.notificationsMode.popover") }}
                </SelectItem>
                <SelectItem value="sidebar">
                  {{ t("settings.appearance.notificationsMode.sidebar") }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="chat-window-mode">
              {{ t("settings.appearance.chatWindowMode.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.chatWindowMode.description") }}
            </FieldDescription>
          </FieldContent>
          <Select v-model="selectedChatWindowMode">
            <SelectTrigger id="chat-window-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="floating">
                  {{ t("settings.appearance.chatWindowMode.floating") }}
                </SelectItem>
                <SelectItem value="sidebar">
                  {{ t("settings.appearance.chatWindowMode.sidebar") }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field v-if="isTauri && platform === 'macos'" orientation="horizontal">
          <FieldContent>
            <FieldLabel for="dock-icon">
              {{ t("settings.appearance.dockIcon.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.appearance.dockIcon.description") }}
            </FieldDescription>
          </FieldContent>
          <Select v-model="dockIcon">
            <SelectTrigger id="dock-icon">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="icon in dockIcons"
                  :key="icon.id"
                  :value="icon.id"
                >
                  <img :src="icon.src" alt="" class="size-5" />
                  {{ icon.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="language">{{
              t("settings.preferences.language.label")
            }}</FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.language.description") }}
            </FieldDescription>
          </FieldContent>
          <Select id="language" v-model="selectedLanguage">
            <SelectTrigger>
              <SelectValue
                :placeholder="t('settings.preferences.language.placeholder')"
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem
                  v-for="language in languages"
                  :key="language.id"
                  :value="language.id"
                >
                  <Component :is="language.icon" />
                  {{ language.name }}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldSet>
    </FieldGroup>
  </div>
</template>
