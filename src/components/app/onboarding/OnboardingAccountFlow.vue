<script lang="ts" setup>
import { useProfilePhoto } from "@/composables/useProfilePhoto"
import { IconAtSign, IconCheck, IconPencil, IconX } from "@/data/icons"
import {
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  usernamesMatch,
  validateUsername,
} from "@/helpers/username"
import { checkUsernameAvailability, claimUsername } from "@/queries/username"
import { updateCurrentUserProfileVisibility } from "@/queries/userSettings"
import { useAuthStore } from "@/stores/authStore"
import { storeToRefs } from "pinia"
import { toast } from "@/helpers/toast"
import { getUserRef } from "@/utils/firebase/firebase-helpers"
import { useDocumentQuery } from "@/utils/firebase/firebase-query"
import { useCurrentUser } from "vuefire"

const { t } = useI18n()

const user = useCurrentUser()
const authStore = useAuthStore()
const { accountProfile } = storeToRefs(authStore)

const userDocRef = computed(() => {
  if (!user.value?.uid) return null
  return getUserRef(user.value.uid)
})

const { data: userData } = useDocumentQuery(userDocRef)

const currentUsername = computed(() => userData.value?.username ?? "")
const currentIsPublic = computed(() => userData.value?.isPublic ?? false)

const optimisticUsername = ref<string | null>(null)
const optimisticIsPublic = ref<boolean | null>(null)

const effectiveUsername = computed(
  () => optimisticUsername.value ?? currentUsername.value
)
const isPublic = computed(
  () => optimisticIsPublic.value ?? currentIsPublic.value
)

const localDisplayName = ref(accountProfile.value?.displayName ?? "")
const localUsername = ref(effectiveUsername.value)

watch(
  () => accountProfile.value?.displayName,
  (value) => {
    localDisplayName.value = value ?? ""
  }
)

watch(effectiveUsername, (value) => {
  localUsername.value = value
})

watch(currentUsername, (value) => {
  if (
    optimisticUsername.value !== null &&
    usernamesMatch(value, optimisticUsername.value)
  ) {
    optimisticUsername.value = null
  }
})

watch(currentIsPublic, (value) => {
  if (optimisticIsPublic.value !== null && value === optimisticIsPublic.value) {
    optimisticIsPublic.value = null
  }
})

const hasPendingChanges = computed(() => {
  const displayNameChanged =
    localDisplayName.value !== (accountProfile.value?.displayName ?? "")
  const usernameChanged = !usernamesMatch(
    localUsername.value,
    effectiveUsername.value
  )
  return displayNameChanged || usernameChanged
})

const isSaving = ref(false)
const isCheckingUsername = ref(false)
const usernameAvailable = ref<boolean | null>(null)
const usernameError = ref<string | null>(null)

const hasUsername = computed(() => {
  const username = effectiveUsername.value
  return username.trim().length >= USERNAME_MIN_LENGTH
})

const checkUsername = async () => {
  const usernameInput = localUsername.value.trim()

  if (usernamesMatch(usernameInput, effectiveUsername.value)) {
    usernameAvailable.value = null
    usernameError.value = null
    return
  }

  const validation = validateUsername(usernameInput)
  if (!validation.valid) {
    usernameAvailable.value = false
    usernameError.value = validation.error
    return
  }

  usernameError.value = null
  isCheckingUsername.value = true
  usernameAvailable.value = await checkUsernameAvailability(usernameInput)
  if (!usernameAvailable.value) {
    usernameError.value = "Username is already taken"
  }
  isCheckingUsername.value = false
}

const debouncedCheckUsername = useDebounceFn(checkUsername, 500)

const handleUsernameInput = () => {
  debouncedCheckUsername()
}

// Called by the welcome page before it leaves this step (Next, Back or the
// step rail). Resolves false when something failed, so the page stays put.
const saveAccountDetails = async (): Promise<boolean> => {
  if (!hasPendingChanges.value) return true
  if (isSaving.value) return false
  isSaving.value = true
  const errors: string[] = []

  try {
    if (localDisplayName.value !== (accountProfile.value?.displayName ?? "")) {
      try {
        await authStore.updateUserProfile({
          displayName: localDisplayName.value,
        })
      } catch (error) {
        errors.push(`Display name: ${(error as Error).message}`)
      }
    }

    if (!usernamesMatch(localUsername.value, effectiveUsername.value)) {
      const usernameInput = localUsername.value.trim()
      const validation = validateUsername(usernameInput)
      if (!validation.valid) {
        errors.push(`Username: ${validation.error}`)
      } else {
        const previousOptimisticUsername = optimisticUsername.value
        optimisticUsername.value = validation.normalized ?? usernameInput
        try {
          const isAvailable = await checkUsernameAvailability(usernameInput)
          if (!isAvailable)
            throw new Error(t("components.teamDialog.errors.usernameTaken"))
          await claimUsername(usernameInput)
        } catch (error) {
          optimisticUsername.value = previousOptimisticUsername
          errors.push(`Username: ${(error as Error).message}`)
        }
      }
    }

    if (errors.length > 0) {
      toast.error("Some changes could not be saved", {
        description: errors.join(", "),
      })
    }
    return errors.length === 0
  } finally {
    isSaving.value = false
  }
}

watch(hasUsername, (hasUser) => {
  if (!hasUser && isPublic.value) {
    const previousIsPublic = isPublic.value
    optimisticIsPublic.value = false
    updateCurrentUserProfileVisibility(false).catch((error) => {
      optimisticIsPublic.value = previousIsPublic
      console.error(error)
    })
  }
})

const toggleIsPublic = async (value: boolean) => {
  if (value && !hasUsername.value) {
    toast.error("Cannot enable public profile", {
      description:
        "Please set a username first before making your profile public.",
    })
    return
  }

  const previousIsPublic = isPublic.value
  optimisticIsPublic.value = value

  try {
    await updateCurrentUserProfileVisibility(value)
    toast.success(t("settings.account.publicProfile.visibilityUpdated"))
  } catch (error) {
    optimisticIsPublic.value = previousIsPublic
    toast.error(t("settings.account.publicProfile.visibilityUpdateFailed"), {
      description: (error as Error).message,
    })
  }
}

defineExpose({ save: saveAccountDetails })

const { displayPhotoURL, isBusy, uploadProfilePhoto, removeProfilePhoto } =
  useProfilePhoto()
</script>

<template>
  <div>
    <FieldGroup>
      <FieldSet>
        <Field orientation="responsive">
          <FieldContent>
            <FieldLabel for="profile-picture">
              {{ t("settings.account.profilePicture.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.account.profilePicture.description") }}
            </FieldDescription>
          </FieldContent>
          <PhotoUploadAvatar
            class="size-10"
            :src="displayPhotoURL"
            :name="accountProfile?.displayName"
            :loading="isBusy"
            @upload="uploadProfilePhoto"
            @remove="removeProfilePhoto"
          />
        </Field>

        <Field orientation="responsive">
          <FieldContent>
            <FieldLabel for="onboarding-preferred-name">
              {{ t("settings.account.preferredName.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.account.preferredName.description") }}
            </FieldDescription>
          </FieldContent>
          <div class="flex items-center gap-2">
            <InputGroup>
              <InputGroupInput
                id="onboarding-preferred-name"
                v-model="localDisplayName"
                :label="t('settings.account.preferredName.inputLabel')"
                :placeholder="t('settings.account.preferredName.placeholder')"
              />
              <InputGroupAddon align="inline-end">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <IconPencil />
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ t("settings.account.preferredName.editPrompt") }}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </InputGroupAddon>
            </InputGroup>
          </div>
        </Field>
      </FieldSet>

      <FieldSeparator />

      <FieldSet>
        <Field orientation="responsive">
          <FieldContent>
            <FieldLabel for="onboarding-username">
              {{ t("settings.account.username.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.account.username.description") }}
            </FieldDescription>
          </FieldContent>
          <div class="flex items-center gap-2">
            <InputGroup>
              <InputGroupInput
                id="onboarding-username"
                v-model="localUsername"
                :placeholder="t('settings.account.username.placeholder')"
                :maxlength="USERNAME_MAX_LENGTH"
                @input="handleUsernameInput"
              />
              <InputGroupAddon align="inline-end">
                <TooltipProvider>
                  <Tooltip v-if="isCheckingUsername">
                    <TooltipTrigger as-child>
                      <Spinner />
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ t("settings.account.username.checking") }}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip v-else-if="usernameAvailable === true">
                    <TooltipTrigger as-child>
                      <IconCheck class="text-success" />
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ t("settings.account.username.available") }}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip v-else-if="usernameAvailable === false">
                    <TooltipTrigger as-child>
                      <IconX class="text-destructive" />
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ usernameError }}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip v-else>
                    <TooltipTrigger as-child>
                      <IconAtSign />
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ t("settings.account.username.checkPrompt") }}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </InputGroupAddon>
            </InputGroup>
          </div>
        </Field>

        <Field orientation="responsive">
          <FieldContent>
            <FieldLabel for="onboarding-is-public">
              {{ t("settings.account.publicProfile.label") }}
            </FieldLabel>
            <FieldDescription>
              {{ t("settings.account.publicProfile.description") }}
            </FieldDescription>
          </FieldContent>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger as-child>
                <span class="inline-block">
                  <Switch
                    id="onboarding-is-public"
                    :model-value="isPublic"
                    :disabled="!hasUsername"
                    @update:model-value="toggleIsPublic"
                  />
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {{
                  !hasUsername
                    ? t("settings.account.publicProfile.requiresUsername")
                    : isPublic
                      ? t("settings.account.publicProfile.availableAt", {
                          url: `/@${localUsername}`,
                        })
                      : t("settings.account.publicProfile.turnOnToEnable")
                }}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </Field>
      </FieldSet>
    </FieldGroup>
  </div>
</template>
