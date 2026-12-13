<script lang="ts" setup>
import {
  changeSubscriptionPlan as changeSubscriptionPlanFn,
  createCheckoutSession as createCheckoutSessionFn,
  type BillingInterval,
  type BillingPlanKey,
} from "@/composables/useFunctions"
import { useTeamActions } from "@/composables/useTeamActions"
import { IconCheck, IconChevronLeft, IconChevronRight } from "@/data/icons"
import { countBillableSeatsFromMembers } from "@/helpers/billing"
import {
  closePendingExternalTab,
  createPendingExternalTab,
  openExternalUrl,
} from "@/helpers/openExternalUrl"
import { setCurrentUserOnboardingState } from "@/queries/userSettings"
import { useBillingStore } from "@/stores/billingStore"
import { storeToRefs } from "pinia"
import { toast } from "@/helpers/toast"

definePage({
  meta: {
    title: "Welcome",
    requiresUser: true,
    layout: "default",
  },
})

const router = useRouter()
const route = useRoute()
const { currentTeam, canManageBilling, teamMembers } = useTeamActions()
const billingStore = useBillingStore()
void billingStore.ensureCatalogLoaded()
const {
  billing,
  catalog: billingCatalog,
  isCatalogLoading: isPricingLoading,
  isEntitled: hasActiveTeamPlan,
  planKey: activePlanKey,
  interval: activeInterval,
  status: billingStatus,
} = storeToRefs(billingStore)
const { refreshBilling } = billingStore

const { t } = useI18n()

const isCheckingOut = ref(false)
const selectedPlanKey = ref<BillingPlanKey | null>(null)
const selectedInterval = ref<BillingInterval | null>(null)

const onboardingSeatCount = computed(() => {
  const quantity = billing.value?.quantity
  if (
    typeof quantity === "number" &&
    Number.isFinite(quantity) &&
    quantity > 0
  ) {
    return Math.floor(quantity)
  }
  return countBillableSeatsFromMembers(teamMembers.value)
})

const canCheckout = computed(() => {
  if (
    !canManageBilling.value ||
    !currentTeam.value?.id ||
    isCheckingOut.value ||
    !billingCatalog.value
  ) {
    return false
  }
  return !!selectedPlanKey.value && !!selectedInterval.value
})

watch(
  () => currentTeam.value?.id,
  (teamId) => {
    selectedPlanKey.value = null
    selectedInterval.value = null

    if (!teamId) return
  },
  { immediate: true }
)

watch(
  [hasActiveTeamPlan, activePlanKey, activeInterval],
  ([hasActive, planKey, interval]) => {
    if (!hasActive || !planKey) return

    selectedPlanKey.value = planKey
    selectedInterval.value = interval ?? "month"
  },
  { immediate: true }
)

const startStepFiveCheckout = async () => {
  if (
    !currentTeam.value?.id ||
    !selectedPlanKey.value ||
    !selectedInterval.value ||
    !canCheckout.value
  ) {
    return
  }

  isCheckingOut.value = true

  try {
    if (hasActiveTeamPlan.value) {
      await changeSubscriptionPlanFn({
        teamId: currentTeam.value.id,
        targetPlanKey: selectedPlanKey.value,
        targetInterval: selectedInterval.value,
      })
      await refreshBilling()
      toast.success(t("pages.pricing.toasts.planUpdated"))
      await completeOnboarding()
      return
    }

    const pendingTab = createPendingExternalTab()
    try {
      const { data } = await createCheckoutSessionFn({
        teamId: currentTeam.value.id,
        planKey: selectedPlanKey.value,
        interval: selectedInterval.value,
      })
      await openExternalUrl(data.url, pendingTab)
    } catch (error) {
      closePendingExternalTab(pendingTab)
      throw error
    }
  } catch (error) {
    toast.error("Unable to continue to checkout.", {
      description: error instanceof Error ? error.message : String(error),
    })
  } finally {
    isCheckingOut.value = false
  }
}

const steps = computed(() => [
  {
    step: 1,
    title: t("pages.welcome.steps.account.title"),
    description: t("pages.welcome.steps.account.description"),
  },
  {
    step: 2,
    title: t("pages.welcome.steps.appearance.title"),
    description: t("pages.welcome.steps.appearance.description"),
  },
  {
    step: 3,
    title: t("pages.welcome.steps.teamWorkspace.title"),
    description: t("pages.welcome.steps.teamWorkspace.description"),
  },
  {
    step: 4,
    title: t("pages.welcome.steps.app.title"),
    description: t("pages.welcome.steps.app.description"),
  },
  {
    step: 5,
    title: t("pages.welcome.steps.plans.title"),
    description: t("pages.welcome.steps.plans.description"),
  },
])

const normalizeStep = (stepValue: unknown): number | null => {
  const rawValue = Array.isArray(stepValue) ? stepValue[0] : stepValue
  if (typeof rawValue !== "string") return null

  const parsed = Number.parseInt(rawValue, 10)
  if (!Number.isFinite(parsed)) return null

  return Math.min(steps.value.length, Math.max(1, parsed))
}

const currentStep = ref(normalizeStep(route.query.step) ?? 1)
const activeStep = computed(() =>
  steps.value.find((step) => step.step === currentStep.value)
)
const totalSteps = computed(() => steps.value.length)

// Keep ?step= in step with the UI so a refresh (or a checkout round trip)
// lands back on the same step.
watch(currentStep, (step) => {
  if (normalizeStep(route.query.step) === step) return
  void router.replace({ query: { ...route.query, step: String(step) } })
})

watch(
  () => route.query.step,
  (stepValue) => {
    const parsedStep = normalizeStep(stepValue)
    if (parsedStep && parsedStep !== currentStep.value) {
      currentStep.value = parsedStep
    }
  }
)

const completeOnboarding = async () => {
  if (currentStep.value !== totalSteps.value || !hasActiveTeamPlan.value) {
    return
  }

  isCheckingOut.value = true
  try {
    await setCurrentUserOnboardingState(false)
    await router.push("/start")
  } catch (error) {
    console.error("[welcome] Failed to persist onboarding completion:", error)
    toast.error("Unable to finish onboarding.", {
      description: error instanceof Error ? error.message : String(error),
    })
  } finally {
    isCheckingOut.value = false
  }
}

// The account step has no Save button: its edits are saved on the way out,
// and a failed save keeps you on the step (its error toast says why).
const accountFlow = useTemplateRef("accountFlow")
const isLeavingStep = ref(false)

const goToStep = async (step: number) => {
  if (step === currentStep.value || isLeavingStep.value) return
  if (currentStep.value === 1 && accountFlow.value) {
    isLeavingStep.value = true
    try {
      if (!(await accountFlow.value.save())) return
    } finally {
      isLeavingStep.value = false
    }
  }
  currentStep.value = step
}

const handlePreviousStep = () => {
  if (currentStep.value > 1) void goToStep(currentStep.value - 1)
}

const handleNextStep = () => {
  if (currentStep.value < totalSteps.value) void goToStep(currentStep.value + 1)
}

const finalStepActionLabel = computed(() =>
  hasActiveTeamPlan.value &&
  selectedPlanKey.value === activePlanKey.value &&
  selectedInterval.value === activeInterval.value
    ? t("pages.welcome.actions.continue")
    : hasActiveTeamPlan.value
      ? t("settings.billing.changePlan.button")
      : t("pages.welcome.actions.continueToCheckout")
)

const finalStepActionDisabled = computed(() => {
  if (isCheckingOut.value) return true
  if (
    hasActiveTeamPlan.value &&
    selectedPlanKey.value === activePlanKey.value &&
    selectedInterval.value === activeInterval.value
  ) {
    return false
  }
  return !canCheckout.value
})

const handleFinalStepAction = async () => {
  if (currentStep.value !== totalSteps.value) return

  if (
    hasActiveTeamPlan.value &&
    selectedPlanKey.value === activePlanKey.value &&
    selectedInterval.value === activeInterval.value
  ) {
    await completeOnboarding()
    return
  }

  await startStepFiveCheckout()
}
</script>

<template>
  <div class="flex grow flex-col">
    <PageHeader />
    <Separator />
    <SidebarProvider
      class="min-h-auto min-w-auto grow overflow-hidden"
      :default-open="true"
    >
      <!-- Step rail (md+); below md the segmented bar in the top bar takes
           over. Every step is reachable, the current one is aria-current. -->
      <Sidebar collapsible="none" class="hidden md:flex">
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>
              {{ t("pages.welcome.stepsLabel") }}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem v-for="step in steps" :key="step.step">
                  <SidebarMenuButton
                    :is-active="step.step === currentStep"
                    :aria-current="
                      step.step === currentStep ? 'step' : undefined
                    "
                    class="h-auto items-start gap-3 py-2.5"
                    @click="goToStep(step.step)"
                  >
                    <span
                      class="mt-px grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium tabular-nums transition-colors"
                      :class="
                        step.step === currentStep
                          ? 'border-primary bg-primary text-primary-foreground'
                          : step.step < currentStep
                            ? 'bg-foreground/10 text-foreground border-transparent'
                            : 'text-muted-foreground'
                      "
                    >
                      <IconCheck
                        v-if="step.step < currentStep"
                        class="size-3.5!"
                      />
                      <template v-else>{{ step.step }}</template>
                    </span>
                    <!-- div, not span: the menu button truncates a trailing
                         span, and the description should wrap. -->
                    <div class="min-w-0">
                      <div
                        class="text-sm font-medium"
                        :class="
                          step.step === currentStep
                            ? 'text-foreground'
                            : 'text-muted-foreground'
                        "
                      >
                        {{ step.title }}
                      </div>
                      <div
                        class="text-muted-foreground text-xs leading-snug font-normal"
                      >
                        {{ step.description }}
                      </div>
                    </div>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <Separator orientation="vertical" class="hidden md:block" />
      <SidebarInset class="bg-background flex min-h-0 min-w-0 grow">
        <div class="border-b">
          <div class="mx-auto w-full max-w-5xl p-5">
            <!-- Segmented progress (below md): each segment jumps to its
               step; py-2.5 keeps a 24px touch hit area around a thin bar. -->
            <div class="mb-3 flex gap-1.5 md:hidden">
              <button
                v-for="step in steps"
                :key="step.step"
                type="button"
                :aria-label="step.title"
                :aria-current="step.step === currentStep ? 'step' : undefined"
                class="group flex-1 py-2.5 outline-none"
                @click="goToStep(step.step)"
              >
                <span
                  class="group-focus-visible:ring-ring/50 block h-1 rounded-full transition-colors group-focus-visible:ring-3"
                  :class="step.step <= currentStep ? 'bg-primary' : 'bg-muted'"
                />
              </button>
            </div>
            <div class="flex items-baseline justify-between gap-4">
              <h1 class="text-xl font-semibold">
                {{ activeStep?.title || t("pages.welcome.content.allSet") }}
              </h1>
              <span class="text-muted-foreground shrink-0 text-sm tabular-nums">
                {{ Math.min(currentStep, totalSteps) }} / {{ totalSteps }}
              </span>
            </div>
            <p class="text-muted-foreground">
              {{
                activeStep?.description ||
                t("pages.welcome.content.allSetDescription")
              }}
            </p>
          </div>
        </div>

        <!-- One centered column (max-w-5xl) shared by the top bar, content and
             bottom bar, so their edges line up at every width. -->
        <div class="min-h-0 min-w-0 grow overflow-y-auto">
          <div class="mx-auto w-full max-w-5xl p-5">
            <OnboardingAccountFlow v-if="currentStep === 1" ref="accountFlow" />
            <OnboardingAppearanceFlow v-else-if="currentStep === 2" />
            <OnboardingTeamWorkspaceFlow v-else-if="currentStep === 3" />
            <OnboardingAppFlow v-else-if="currentStep === 4" />
            <OnboardingPlansFlow
              v-else-if="currentStep === 5"
              v-model:selected-plan-key="selectedPlanKey"
              v-model:selected-interval="selectedInterval"
              :has-active-plan="hasActiveTeamPlan"
              :active-plan-key="activePlanKey"
              :active-interval="activeInterval"
              :billing-status="billingStatus"
              :can-manage-billing="canManageBilling"
              :is-pricing-loading="isPricingLoading"
              :billing-catalog="billingCatalog"
              :seat-count="onboardingSeatCount"
            />
          </div>
        </div>

        <div class="pb-safe-bottom border-t">
          <div
            class="mx-auto flex w-full max-w-5xl items-center justify-between gap-2 p-3"
          >
            <!-- invisible (not v-if) on step 1 so Next never shifts. -->
            <Button
              variant="ghost"
              :class="{ invisible: currentStep === 1 }"
              @click="handlePreviousStep"
            >
              <IconChevronLeft />
              {{ t("pages.welcome.actions.back") }}
            </Button>
            <Button
              v-if="currentStep < totalSteps"
              :disabled="isLeavingStep"
              @click="handleNextStep"
            >
              <Spinner v-if="isLeavingStep" />
              {{ t("common.next") }}
              <IconChevronRight v-if="!isLeavingStep" />
            </Button>
            <Button
              v-else
              :disabled="finalStepActionDisabled"
              @click="handleFinalStepAction"
            >
              <Spinner v-if="isCheckingOut" />
              <template v-else>
                {{ finalStepActionLabel }}
                <IconChevronRight />
              </template>
            </Button>
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  </div>
</template>
