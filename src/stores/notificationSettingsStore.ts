/**
 * Notification Settings Store
 * ===========================
 *
 * Owns the per-user notification preferences — channel toggles (email/in-app/
 * native), category opt-ins (communication/marketing), and delivery frequency.
 * Backed by the per-user `users/{uid}/settings/notifications` document.
 *
 * Unlike the other settings concerns, this one is **cache-authoritative, not
 * localStorage-backed**: `notificationSettings` reads straight from the realtime
 * TanStack cache (`useDocumentQuery` → `normalizeNotificationSettings`), and a
 * toggle applies its optimistic value into that cache via the shared `useRunWrite`
 * seam — held until the server ack reconciles it, rolled back on failure. A
 * single-flight `isUpdatingNotifications` guard serializes toggles.
 *
 * Also owns `sendTestNotification`, which fires a server-side test through the
 * callable. The native test lands in `users/{uid}/nativeNotifications`, so it
 * exercises the same path real alerts take (`useNativeNotificationDelivery`).
 *
 * Distinct from `useNotifications` (the in-app notification *feed*): this store
 * is the *settings*. Extracted from the former `settingsStore` monolith as
 * phase 2 of its split; its sole consumer is `SettingsNotifications.vue`.
 */

import { sendTestNotification as sendTestNotificationCallable } from "@/composables/useFunctions"
import { isMainTauriWindow, isTauri } from "@/composables/usePlatform"
import { toast } from "@/helpers/toast"
import { firestore } from "@/modules/firebase"
import { queryClient } from "@/modules/queryClient"
import {
  areNotificationSettingsEqual,
  cloneNotificationSettings,
  normalizeNotificationFrequency,
  normalizeNotificationSettings,
  type NotificationFrequency,
  type UserNotificationSettings,
} from "@/types/notifications"
import { getErrorMessage } from "@/utils/firebase/firebase-errors"
import { useRunWrite } from "@/utils/firebase/firebase-mutation"
import { useDocumentQuery } from "@/utils/firebase/firebase-query"
import { queryKeys } from "@/utils/firebase/firebase-query-keys"
import { mutateSetDocument } from "@/utils/firebase/firebase-sync-engine"
import { until } from "@vueuse/core"
import { doc } from "firebase/firestore"
import { defineStore } from "pinia"
import { useCurrentUser } from "vuefire"

const SETTINGS_LOAD_TIMEOUT_MS = 10_000

export const useNotificationSettingsStore = defineStore(
  "notificationSettings",
  () => {
    const user = useCurrentUser()

    const notificationSettingsDocRef = computed(() => {
      if (!user.value?.uid) return null
      return doc(
        firestore,
        "users",
        user.value.uid,
        "settings",
        "notifications"
      )
    })

    const { data: notificationSettingsDoc, isLoading: notificationPending } =
      useDocumentQuery(notificationSettingsDocRef)

    const isUpdatingNotifications = ref<string | null>(null)

    // Reads straight from the realtime cache; the toggle below applies its
    // optimistic value into that cache (held until the server ack reconciles it),
    // which replaces the former optimistic-ref + reconcile-clear watch.
    const notificationSettings = computed(() =>
      normalizeNotificationSettings(notificationSettingsDoc.value)
    )

    const runWrite = useRunWrite("settings.notifications")

    async function persistNotificationSettings(
      key: string,
      patch: {
        channels?: Partial<UserNotificationSettings["channels"]>
        categories?: Partial<UserNotificationSettings["categories"]>
        frequency?: NotificationFrequency
      },
      messages: {
        success: string
        error: string
      }
    ): Promise<boolean> {
      const docRef = notificationSettingsDocRef.value
      if (!docRef || isUpdatingNotifications.value !== null) {
        return false
      }

      isUpdatingNotifications.value = key

      try {
        // Until the saved settings arrive the switches show defaults, and
        // changing one must not save those over the real ones.
        await until(notificationSettingsDoc).not.toBeUndefined({
          timeout: SETTINGS_LOAD_TIMEOUT_MS,
          throwOnTimeout: true,
        })

        const previous = cloneNotificationSettings(notificationSettings.value)
        const next: UserNotificationSettings = {
          ...previous,
          ...patch,
          channels: { ...previous.channels, ...patch.channels },
          categories: { ...previous.categories, ...patch.categories },
        }
        if (areNotificationSettingsEqual(previous, next)) return true

        const cacheKey = queryKeys.doc(docRef.path)
        const previousCache =
          queryClient.getQueryData<Record<string, unknown>>(cacheKey)
        await runWrite({
          keys: [cacheKey],
          apply: () =>
            queryClient.setQueryData(
              cacheKey,
              next as unknown as Record<string, unknown>
            ),
          rollback: () => queryClient.setQueryData(cacheKey, previousCache),
          fn: async () => {
            await mutateSetDocument(docRef, patch, {
              source: "settings.notifications.persist",
              merge: true,
            })
          },
        })
        toast.success(messages.success)
        return true
      } catch (error) {
        toast.error(messages.error, {
          description: getErrorMessage(error),
        })
        return false
      } finally {
        isUpdatingNotifications.value = null
      }
    }

    async function updateNotificationCategory(
      category: "communication" | "marketing" | "security",
      value: boolean
    ): Promise<boolean> {
      return persistNotificationSettings(
        category,
        { categories: { [category]: value } },
        {
          success: "Notification category updated",
          error: "Failed to update notification category",
        }
      )
    }

    async function updateNotificationFrequency(
      value: unknown
    ): Promise<boolean> {
      if (typeof value !== "string") return false
      const frequency: NotificationFrequency =
        normalizeNotificationFrequency(value)

      return persistNotificationSettings(
        "frequency",
        { frequency },
        {
          success: "Notification frequency updated",
          error: "Failed to update notification frequency",
        }
      )
    }

    async function updateNotificationChannel(
      channel: "email" | "inApp" | "native",
      value: boolean
    ): Promise<boolean> {
      return persistNotificationSettings(
        channel,
        { channels: { [channel]: value } },
        {
          success: "Notification channel updated",
          error: "Failed to update notification channel",
        }
      )
    }

    const isSendingTestNotification = ref<"email" | "inApp" | "native" | null>(
      null
    )

    async function sendTestNotification(
      channel: "email" | "inApp" | "native"
    ): Promise<boolean> {
      if (isSendingTestNotification.value) return false
      if (channel === "native" && !isTauri.value) {
        toast.error("App notifications are only available in the desktop app")
        return false
      }
      if (channel === "native" && !isMainTauriWindow.value) {
        toast.error(
          "Native notifications can only be tested from the main window"
        )
        return false
      }

      isSendingTestNotification.value = channel

      try {
        const response = await sendTestNotificationCallable({ channel })
        toast.success(
          response.data.queued
            ? "Test notification queued for your digest"
            : "Test notification sent"
        )
        return true
      } catch (error) {
        toast.error("Failed to send test notification", {
          description: getErrorMessage(error),
        })
        return false
      } finally {
        isSendingTestNotification.value = null
      }
    }

    const isNotificationLoading = computed(() => notificationPending.value)

    return {
      notificationSettings,
      isUpdatingNotifications,
      isNotificationLoading,
      updateNotificationCategory,
      updateNotificationFrequency,
      updateNotificationChannel,
      sendTestNotification,
      isSendingTestNotification,
    }
  }
)
