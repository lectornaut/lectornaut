<script lang="ts" setup>
import { isTauri, platform } from "@/composables/usePlatform"
import {
  type ShortcutRecorderTarget,
  useShortcutRecorder,
} from "@/composables/useShortcutRecorder"
import { IconCheck, IconRotateCcw, IconSettings2 } from "@/data/icons"
import { defaultFileDropOverlayShortcutKeys } from "@/helpers/defaults"
import {
  getHotkeyCombos,
  hotkeyToDisplayKeys,
  normalizeHotkeyCombo,
} from "@/helpers/shortcuts"
import { openExternalUrl } from "@/helpers/openExternalUrl"
import {
  checkForUpdates,
  downloadAndInstallUpdate,
  isCheckingForUpdates,
  lastCheckResult,
  restartToApplyUpdate,
  updateDownloadDetail,
  updateDownloadPercent,
  updateStage,
} from "@/modules/updater"
import { useAppPreferencesStore } from "@/stores/appPreferencesStore"
import { storeToRefs } from "pinia"
import { TOAST_DURATION, toast } from "@/helpers/toast"

const { t } = useI18n()

const appPreferencesStore = useAppPreferencesStore()
const {
  runOnStartup,
  menuBar,
  confirmClose,
  badgeCount,
  automaticUpdates,
  lastUpdateCheck,
  fileDropOverlayDragDrop,
  fileDropOverlayShortcut,
  fileDropOverlayShortcutKeys,
  openInDesktopApp,
  readAloudEnabled,
  dictationEnabled,
  isUpdatingPreferences,
} = storeToRefs(appPreferencesStore)
const { autostartStatus } = storeToRefs(appPreferencesStore)
const {
  updatePreference,
  updateShortcutKeys,
  refreshAutostartStatus,
  setRunOnStartup,
} = appPreferencesStore

const toBoolean = (value: unknown): boolean => value === true

/**
 * Device-local prefs (useStorage-backed) apply synchronously, so unlike the
 * Firestore-backed `updatePreference` path there's no async layer that
 * toasts — confirm here so every switch on this page acknowledges the change.
 */
const localPreferenceRefs = {
  menuBar,
  confirmClose,
  openInDesktopApp,
  automaticUpdates,
}
const updateLocalPreference = (
  key: keyof typeof localPreferenceRefs,
  value: unknown
) => {
  localPreferenceRefs[key].value = toBoolean(value)
  toast.success(t("settings.preferences.updateSuccess"), {
    duration: TOAST_DURATION.short,
  })
}

const handleRunOnStartup = async (value: unknown) => {
  await setRunOnStartup(toBoolean(value))
  // Blocked by the OS: the inline notice says so; "updated" would be a lie.
  if (autostartStatus.value !== "blocked") {
    toast.success(t("settings.preferences.updateSuccess"), {
      duration: TOAST_DURATION.short,
    })
  }
}

// OS-owned state can change while the app is in the background, typically in
// the System Settings pane opened from here, so re-read it on every return.
const isWindowFocused = useWindowFocus()
watch(
  isWindowFocused,
  (focused) => {
    if (focused && isTauri.value) void refreshAutostartStatus()
  },
  { immediate: true }
)

// "denied" when the OS (desktop) or the browser (web) blocks the microphone.
const microphonePermission = usePermission("microphone")

const SYSTEM_SETTINGS_URLS: Record<string, Record<string, string>> = {
  loginItems: {
    macos: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
    windows: "ms-settings:startupapps",
  },
  microphone: {
    macos:
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    windows: "ms-settings:privacy-microphone",
  },
}
// Only the desktop app can deep-link into OS settings (Linux has no standard pane).
const systemSettingsUrl = (pane: "loginItems" | "microphone") =>
  isTauri.value ? SYSTEM_SETTINGS_URLS[pane]?.[platform.value] : undefined

const version = __APP_VERSION__

const lastCheckedTimeAgo = useTimeAgo(
  computed(() => lastUpdateCheck.value || Date.now())
)

const handleCheckForUpdates = async () => {
  try {
    const result = await checkForUpdates()
    lastUpdateCheck.value = Date.now()

    if (result.status === "up-to-date") {
      toast.success(t("settings.preferences.checkForUpdates.labelUpToDate"), {
        description: t("settings.preferences.checkForUpdates.description", {
          version,
        }),
      })
    }
  } catch (error) {
    console.error("Error checking for updates:", error)
  }
}

const handleUpdateNow = async () => {
  if (!lastCheckResult.value?.update) return

  try {
    await downloadAndInstallUpdate(lastCheckResult.value.update)
  } catch (error) {
    console.error("Error downloading update:", error)
  }
}

// Keyboard shortcut recorder (using shared composable)
const recorderRef = ref<ShortcutRecorderTarget>(null)

const {
  isRecording,
  startRecording: startRecordingBase,
  stopRecording,
  handleRecorderFocus,
  handleRecorderBlur,
  handleRecorderClick,
  handleRecorderKeydown,
} = useShortcutRecorder({
  onRecord: (hotkeys) => {
    // Recording is done — release the global-hotkey mute and drop focus
    // BEFORE persisting: the persist gate disables the input, and a focused
    // element that becomes disabled never fires `blur`, which would leave
    // global hotkeys muted.
    stopRecording()
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
    // The recorder emits a single Mod-notation combo (e.g. "Mod+Shift+D");
    // persist it verbatim for the Tauri global-shortcut registration (the
    // store applies it optimistically, so the display updates immediately).
    void updateShortcutKeys(getHotkeyCombos(hotkeys)[0] ?? "")
  },
})

const startRecording = () => {
  startRecordingBase(recorderRef.value)
}

const handleRecorderGroupClick = (event: MouseEvent) => {
  const target = event.target as HTMLElement | null
  if (target?.closest("button, a, [role='button']")) {
    return
  }

  startRecordingBase(event.currentTarget)
}

const displayKeys = computed(() =>
  hotkeyToDisplayKeys(fileDropOverlayShortcutKeys.value)
)

const isDefaultShortcut = computed(
  () =>
    normalizeHotkeyCombo(fileDropOverlayShortcutKeys.value) ===
    normalizeHotkeyCombo(defaultFileDropOverlayShortcutKeys)
)

const restoreDefaultShortcut = () => {
  void updateShortcutKeys(defaultFileDropOverlayShortcutKeys)
}
</script>

<template>
  <div class="p-6">
    <FieldGroup>
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel>
              {{ t("settings.preferences.system.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.system.description") }}
            </FieldDescription>
          </FieldContent>
        </Field>
        <Field v-if="isTauri" orientation="horizontal">
          <FieldContent>
            <FieldLabel for="run-on-startup">
              {{ t("settings.preferences.runOnStartup.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.runOnStartup.description") }}
            </FieldDescription>
            <FieldError v-if="autostartStatus === 'blocked'">
              {{ t("settings.preferences.runOnStartup.blocked") }}
              <Button
                v-if="systemSettingsUrl('loginItems')"
                variant="link"
                class="text-destructive h-auto p-0"
                @click="openExternalUrl(systemSettingsUrl('loginItems')!)"
              >
                {{ t("settings.preferences.openSystemSettings") }}
              </Button>
            </FieldError>
          </FieldContent>
          <Switch
            id="run-on-startup"
            :model-value="runOnStartup"
            @update:model-value="handleRunOnStartup"
          />
        </Field>
        <Field v-if="isTauri" orientation="horizontal">
          <FieldContent>
            <FieldLabel for="confirm-close">
              {{ t("settings.preferences.confirmClose.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.confirmClose.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="confirm-close"
            :model-value="confirmClose"
            @update:model-value="updateLocalPreference('confirmClose', $event)"
          />
        </Field>
        <Field v-if="isTauri" orientation="horizontal">
          <FieldContent>
            <FieldLabel for="menu-bar">
              {{ t("settings.preferences.menuBar.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.menuBar.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="menu-bar"
            :model-value="menuBar"
            @update:model-value="updateLocalPreference('menuBar', $event)"
          />
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="badge-count">
              {{ t("settings.preferences.badgeCount.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.badgeCount.description") }}
            </FieldDescription>
          </FieldContent>
          <InputGroupButton
            v-if="isUpdatingPreferences === 'badgeCount'"
            variant="ghost"
            size="icon-xs"
            disabled
          >
            <Spinner />
          </InputGroupButton>
          <Switch
            id="badge-count"
            :disabled="isUpdatingPreferences !== null"
            :model-value="badgeCount"
            @update:model-value="
              updatePreference('badgeCount', toBoolean($event))
            "
          />
        </Field>
        <Field v-if="!isTauri" orientation="horizontal">
          <FieldContent>
            <FieldLabel for="open-in-desktop-app">
              {{ t("settings.preferences.openInDesktopApp.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.openInDesktopApp.description") }}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="open-in-desktop-app"
            :model-value="openInDesktopApp"
            @update:model-value="
              updateLocalPreference('openInDesktopApp', $event)
            "
          />
        </Field>
      </FieldSet>
      <FieldSeparator />
      <FieldSet>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel>
              {{ t("settings.preferences.speech.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.speech.description") }}
            </FieldDescription>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="read-aloud">
              {{ t("settings.preferences.readAloud.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.readAloud.description") }}
            </FieldDescription>
          </FieldContent>
          <InputGroupButton
            v-if="isUpdatingPreferences === 'readAloudEnabled'"
            variant="ghost"
            size="icon-xs"
            disabled
          >
            <Spinner />
          </InputGroupButton>
          <Switch
            id="read-aloud"
            :disabled="isUpdatingPreferences !== null"
            :model-value="readAloudEnabled"
            @update:model-value="
              updatePreference('readAloudEnabled', toBoolean($event))
            "
          />
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel for="dictation">
              {{ t("settings.preferences.dictation.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.preferences.dictation.description") }}
            </FieldDescription>
            <FieldError
              v-if="dictationEnabled && microphonePermission === 'denied'"
            >
              {{ t("settings.preferences.dictation.micDenied") }}
              <Button
                v-if="systemSettingsUrl('microphone')"
                variant="link"
                class="text-destructive h-auto p-0"
                @click="openExternalUrl(systemSettingsUrl('microphone')!)"
              >
                {{ t("settings.preferences.openSystemSettings") }}
              </Button>
            </FieldError>
          </FieldContent>
          <InputGroupButton
            v-if="isUpdatingPreferences === 'dictationEnabled'"
            variant="ghost"
            size="icon-xs"
            disabled
          >
            <Spinner />
          </InputGroupButton>
          <Switch
            id="dictation"
            :disabled="isUpdatingPreferences !== null"
            :model-value="dictationEnabled"
            @update:model-value="
              updatePreference('dictationEnabled', toBoolean($event))
            "
          />
        </Field>
      </FieldSet>
      <template v-if="isTauri">
        <FieldSeparator />
        <FieldSet>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel>
                {{ t("settings.preferences.shortcuts.label") }}
              </FieldLabel>
              <FieldDescription>
                {{ t("settings.preferences.shortcuts.description") }}
              </FieldDescription>
            </FieldContent>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel for="file-drop-overlay-drag-drop">
                {{ t("settings.preferences.fileDropOverlayDragDrop.label") }}
              </FieldLabel>
              <FieldDescription>
                {{
                  t("settings.preferences.fileDropOverlayDragDrop.description")
                }}
              </FieldDescription>
            </FieldContent>
            <InputGroupButton
              v-if="isUpdatingPreferences === 'fileDropOverlayDragDrop'"
              variant="ghost"
              size="icon-xs"
              disabled
            >
              <Spinner />
            </InputGroupButton>
            <Switch
              id="file-drop-overlay-drag-drop"
              :disabled="isUpdatingPreferences !== null"
              :model-value="fileDropOverlayDragDrop"
              @update:model-value="
                updatePreference('fileDropOverlayDragDrop', toBoolean($event))
              "
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel for="file-drop-overlay-shortcut">
                {{ t("settings.preferences.fileDropOverlayShortcut.label") }}
              </FieldLabel>
              <FieldDescription>
                {{
                  t("settings.preferences.fileDropOverlayShortcut.description")
                }}
              </FieldDescription>
            </FieldContent>
            <InputGroupButton
              v-if="isUpdatingPreferences === 'fileDropOverlayShortcut'"
              variant="ghost"
              size="icon-xs"
              disabled
            >
              <Spinner />
            </InputGroupButton>
            <Switch
              id="file-drop-overlay-shortcut"
              :disabled="isUpdatingPreferences !== null"
              :model-value="fileDropOverlayShortcut"
              @update:model-value="
                updatePreference('fileDropOverlayShortcut', toBoolean($event))
              "
            />
          </Field>
          <Field v-if="fileDropOverlayShortcut" orientation="horizontal">
            <FieldContent>
              <FieldLabel for="file-drop-overlay-shortcut-keys">
                {{
                  t("settings.preferences.fileDropOverlayShortcutKeys.label")
                }}
              </FieldLabel>
              <FieldDescription>
                {{
                  t(
                    "settings.preferences.fileDropOverlayShortcutKeys.description"
                  )
                }}
              </FieldDescription>
            </FieldContent>
            <InputGroup
              class="w-min gap-1"
              :data-disabled="isUpdatingPreferences !== null"
              @click="handleRecorderGroupClick"
            >
              <InputGroupAddon>
                <KbdGroup>
                  <Kbd v-for="key in displayKeys" :key="key">
                    {{ key }}
                  </Kbd>
                </KbdGroup>
              </InputGroupAddon>
              <InputGroupInput
                ref="recorderRef"
                readonly
                :disabled="isUpdatingPreferences !== null"
                :placeholder="
                  t(
                    'settings.preferences.fileDropOverlayShortcutKeys.recording'
                  )
                "
                @focus="handleRecorderFocus"
                @click="handleRecorderClick"
                @keydown="handleRecorderKeydown"
                @blur="handleRecorderBlur"
              />
              <TooltipProvider>
                <InputGroupAddon align="inline-end" class="gap-1">
                  <Tooltip v-if="!isDefaultShortcut">
                    <TooltipTrigger as-child>
                      <InputGroupButton
                        :aria-label="
                          t(
                            'settings.preferences.fileDropOverlayShortcutKeys.restoreDefault'
                          )
                        "
                        size="icon-xs"
                        :disabled="isUpdatingPreferences !== null"
                        @mousedown.prevent
                        @click="restoreDefaultShortcut"
                      >
                        <IconRotateCcw />
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t(
                          "settings.preferences.fileDropOverlayShortcutKeys.restoreDefault"
                        )
                      }}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip v-if="isRecording">
                    <TooltipTrigger as-child>
                      <InputGroupButton
                        :aria-label="
                          t(
                            'settings.preferences.fileDropOverlayShortcutKeys.recording'
                          )
                        "
                        size="icon-xs"
                        :disabled="isUpdatingPreferences !== null"
                      >
                        <IconCheck />
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t(
                          "settings.preferences.fileDropOverlayShortcutKeys.recording"
                        )
                      }}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip v-else>
                    <TooltipTrigger as-child>
                      <InputGroupButton
                        :aria-label="
                          t(
                            'settings.preferences.fileDropOverlayShortcutKeys.recording'
                          )
                        "
                        size="icon-xs"
                        :disabled="isUpdatingPreferences !== null"
                        @mousedown.prevent
                        @click="startRecording"
                      >
                        <IconSettings2 />
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{
                        t(
                          "settings.preferences.fileDropOverlayShortcutKeys.recording"
                        )
                      }}
                    </TooltipContent>
                  </Tooltip>
                </InputGroupAddon>
              </TooltipProvider>
            </InputGroup>
          </Field>
        </FieldSet>
        <FieldSeparator />
        <FieldSet>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel>
                {{ t("settings.preferences.updates.label") }}
              </FieldLabel>
              <FieldDescription>
                {{ t("settings.preferences.updates.description") }}
              </FieldDescription>
            </FieldContent>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel>
                <template v-if="updateStage === 'ready'">
                  {{ t("updater.downloaded") }}
                </template>
                <template v-else-if="updateStage === 'downloading'">
                  {{ t("updater.downloading") }}
                </template>
                <template v-else-if="lastCheckResult?.status === 'available'">
                  {{
                    t(
                      "settings.preferences.checkForUpdates.labelUpdateAvailable"
                    )
                  }}
                </template>
                <template v-else-if="lastCheckResult?.status === 'up-to-date'">
                  {{ t("settings.preferences.checkForUpdates.labelUpToDate") }}
                </template>
                <template v-else>
                  {{ t("settings.preferences.checkForUpdates.label") }}
                </template>
              </FieldLabel>
              <FieldDescription>
                <template v-if="updateStage === 'ready'">
                  {{ t("updater.restartToApply") }}
                </template>
                <template
                  v-else-if="
                    updateStage === 'downloading' && updateDownloadDetail
                  "
                >
                  <span class="tabular-nums">{{ updateDownloadDetail }}</span>
                </template>
                <template v-else-if="lastCheckResult?.status === 'available'">
                  {{
                    t(
                      "settings.preferences.checkForUpdates.descriptionAvailable",
                      { version: lastCheckResult.version }
                    )
                  }}
                </template>
                <template v-else>
                  {{
                    t("settings.preferences.checkForUpdates.description", {
                      version,
                    })
                  }}
                </template>
              </FieldDescription>
            </FieldContent>
            <Button
              v-if="updateStage === 'ready'"
              @click="restartToApplyUpdate"
            >
              {{ t("updater.restart") }}
            </Button>
            <Button
              v-else-if="updateStage === 'downloading'"
              disabled
              class="tabular-nums"
            >
              <Spinner />
              {{
                t("updater.downloadingPercent", {
                  percent: updateDownloadPercent,
                })
              }}
            </Button>
            <Button
              v-else-if="lastCheckResult?.status === 'available'"
              @click="handleUpdateNow"
            >
              {{ t("settings.preferences.checkForUpdates.actionUpdate") }}
            </Button>
            <Button
              v-else
              variant="secondary"
              :disabled="isCheckingForUpdates"
              @click="handleCheckForUpdates"
            >
              <Spinner v-if="isCheckingForUpdates" />
              {{ t("settings.preferences.checkForUpdates.action") }}
            </Button>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel for="automatic-updates">
                {{ t("settings.preferences.automaticUpdates.label") }}
              </FieldLabel>
              <FieldDescription>
                {{
                  t("settings.preferences.automaticUpdates.description", {
                    timeAgo: lastUpdateCheck
                      ? lastCheckedTimeAgo
                      : t("settings.preferences.checkForUpdates.action"),
                  })
                }}
              </FieldDescription>
            </FieldContent>
            <Switch
              id="automatic-updates"
              :model-value="automaticUpdates"
              @update:model-value="
                updateLocalPreference('automaticUpdates', $event)
              "
            />
          </Field>
        </FieldSet>
      </template>
    </FieldGroup>
  </div>
</template>
