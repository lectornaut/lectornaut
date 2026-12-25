<script lang="ts" setup>
import {
  changeSubscriptionPlan as changeSubscriptionPlanFn,
  createCheckoutSession as createCheckoutSessionFn,
  type BillingInterval,
  type BillingPlanKey,
} from "@/composables/useFunctions"
import { usePlanFeatures } from "@/composables/usePlanFeatures"
import { usePlanPrices } from "@/composables/usePlanPrices"
import { useTeamActions } from "@/composables/useTeamActions"
import { IconCircleCheck } from "@/data/icons"
import { hasActiveLikeBillingStatus } from "@/helpers/billing"
import {
  formatPlanAuditLogRetention,
  formatPlanModelsAdded,
  formatPlanWorkspaces,
  formatPlanTokenAllowance,
} from "@/helpers/defaults"
import {
  closePendingExternalTab,
  createPendingExternalTab,
  openExternalUrl,
} from "@/helpers/openExternalUrl"
import { useBillingStore } from "@/stores/billingStore"
import { storeToRefs } from "pinia"
import { toast } from "@/helpers/toast"
import { useCurrentUser } from "vuefire"

definePage({
  meta: {
    title: "Pricing",
    description: "Choose a plan. Cancel anytime.",
    layout: "landing",
  },
})

const { t } = useI18n()
const router = useRouter()
const user = useCurrentUser()
const { canManageBilling, currentTeam } = useTeamActions()
const billingStore = useBillingStore()
const { getPlanPrice, isLoading: isPricingLoading } = usePlanPrices()
const { tokenLine, modelsLine, workspacesLine, auditLogsLine } =
  usePlanFeatures()
const {
  planKey: activePlanKey,
  interval: activeInterval,
  status,
} = storeToRefs(billingStore)
const { refreshBilling } = billingStore
const actionLoadingPlanId = ref<BillingPlanKey | null>(null)
type BillingDuration = "monthly" | "annual"

const billingDuration = computed(() => [
  {
    title: t("pages.pricing.billing.monthly"),
    value: "monthly" as const,
  },
  {
    title: t("pages.pricing.billing.annual"),
    value: "annual" as const,
  },
])

const activeBillingDuration = ref<BillingDuration>("monthly")

const selectedInterval = computed<BillingInterval>(() =>
  activeBillingDuration.value === "monthly" ? "month" : "year"
)

const hasActiveSubscription = computed(() => {
  return hasActiveLikeBillingStatus(status.value)
})

const canManageCurrentTeamBilling = computed(
  () => !!user.value && !!currentTeam.value?.id && canManageBilling.value
)

const isCurrentSelection = (planId: BillingPlanKey): boolean => {
  return (
    hasActiveSubscription.value &&
    activePlanKey.value === planId &&
    activeInterval.value === selectedInterval.value
  )
}

const getActionLabel = (planId: BillingPlanKey): string => {
  if (!user.value) return t("pages.pricing.plans.cta.getStarted")
  if (!canManageCurrentTeamBilling.value)
    return t("settings.billing.noPermission")
  if (isCurrentSelection(planId)) return t("settings.billing.currentPlan.label")
  if (hasActiveSubscription.value)
    return t("settings.billing.changePlan.button")
  return t("settings.billing.currentPlan.subscribeButton")
}

const isActionDisabled = (planId: BillingPlanKey): boolean => {
  if (actionLoadingPlanId.value !== null) return true
  if (!user.value) return false
  if (!canManageCurrentTeamBilling.value) return true
  return isCurrentSelection(planId)
}

const handlePlanAction = async (planId: BillingPlanKey): Promise<void> => {
  if (!user.value) {
    await router.push("/enter")
    return
  }

  if (!currentTeam.value?.id) {
    toast.error(t("pages.pricing.errors.selectTeam"))
    return
  }

  if (!canManageBilling.value) {
    toast.error(t("pages.pricing.errors.noPermission"))
    return
  }

  if (isCurrentSelection(planId)) return

  actionLoadingPlanId.value = planId

  try {
    if (hasActiveSubscription.value) {
      await changeSubscriptionPlanFn({
        teamId: currentTeam.value.id,
        targetPlanKey: planId,
        targetInterval: selectedInterval.value,
      })
      await refreshBilling()
      toast.success(t("pages.pricing.toasts.planUpdated"))
      return
    }

    const pendingTab = createPendingExternalTab()
    try {
      const { data } = await createCheckoutSessionFn({
        teamId: currentTeam.value.id,
        planKey: planId,
        interval: selectedInterval.value,
      })

      await openExternalUrl(data.url, pendingTab)
    } catch (error) {
      closePendingExternalTab(pendingTab)
      throw error
    }
  } catch (error) {
    toast.error("Unable to continue with billing.", {
      description: error instanceof Error ? error.message : String(error),
    })
  } finally {
    actionLoadingPlanId.value = null
  }
}

const getDisplayedPrice = (
  planId: BillingPlanKey,
  interval: BillingInterval
): string =>
  getPlanPrice(planId, interval) ??
  (isPricingLoading.value ? t("states.loading") : t("states.unavailable"))

const pricingPlans = computed(() => [
  {
    title: t("pages.pricing.plans.personal.title"),
    id: "personal" as BillingPlanKey,
    monthlyPrice: getDisplayedPrice("personal", "month"),
    annualPrice: getDisplayedPrice("personal", "year"),
    overview: [
      tokenLine("personal"),
      modelsLine("personal"),
      workspacesLine("personal"),
      auditLogsLine("personal"),
      t("pages.pricing.features.agentsToolsWorkflows"),
      t("pages.pricing.features.connections"),
    ],
  },
  {
    title: t("pages.pricing.plans.professional.title"),
    id: "professional" as BillingPlanKey,
    monthlyPrice: getDisplayedPrice("professional", "month"),
    annualPrice: getDisplayedPrice("professional", "year"),
    overview: [
      tokenLine("professional"),
      modelsLine("professional"),
      workspacesLine("professional"),
      auditLogsLine("professional"),
      t("pages.pricing.features.everythingInPersonal"),
    ],
  },
  {
    title: t("pages.pricing.plans.business.title"),
    id: "business" as BillingPlanKey,
    monthlyPrice: getDisplayedPrice("business", "month"),
    annualPrice: getDisplayedPrice("business", "year"),
    overview: [
      tokenLine("business"),
      modelsLine("business"),
      workspacesLine("business"),
      auditLogsLine("business"),
      t("pages.pricing.features.everythingInProfessional"),
    ],
  },
  {
    title: t("pages.pricing.plans.enterprise.title"),
    id: "enterprise" as BillingPlanKey,
    monthlyPrice: getDisplayedPrice("enterprise", "month"),
    annualPrice: getDisplayedPrice("enterprise", "year"),
    overview: [
      tokenLine("enterprise"),
      modelsLine("enterprise"),
      workspacesLine("enterprise"),
      auditLogsLine("enterprise"),
      t("pages.pricing.features.everythingInBusiness"),
      t("pages.pricing.features.sso"),
    ],
  },
])

// Only what the product enforces per plan (see settingsPlanFeatures).
const comparisonPlans = computed(() => [
  {
    feature: t("pages.pricing.comparison.features.aiTokens"),
    personal: formatPlanTokenAllowance("personal"),
    professional: formatPlanTokenAllowance("professional"),
    business: formatPlanTokenAllowance("business"),
    enterprise: t("pages.pricing.comparison.unlimited"),
  },
  {
    feature: t("pages.pricing.comparison.features.workspaces"),
    personal: formatPlanWorkspaces("personal"),
    professional: formatPlanWorkspaces("professional"),
    business: formatPlanWorkspaces("business"),
    enterprise: t("pages.pricing.comparison.unlimited"),
  },
  {
    feature: t("pages.pricing.comparison.features.models"),
    personal: formatPlanModelsAdded("personal"),
    professional: formatPlanModelsAdded("professional"),
    business: formatPlanModelsAdded("business"),
    enterprise: formatPlanModelsAdded("enterprise"),
  },
  {
    feature: t("pages.pricing.comparison.features.auditLogRetention"),
    personal: formatPlanAuditLogRetention("personal"),
    professional: formatPlanAuditLogRetention("professional"),
    business: formatPlanAuditLogRetention("business"),
    enterprise: t("pages.pricing.comparison.unlimited"),
  },
  {
    feature: t("pages.pricing.comparison.features.auditLogExport"),
    personal: t("pages.pricing.comparison.common.no"),
    professional: t("pages.pricing.comparison.common.no"),
    business: t("pages.pricing.comparison.common.no"),
    enterprise: t("pages.pricing.comparison.common.yes"),
  },
  {
    feature: t("pages.pricing.comparison.features.sso"),
    personal: t("pages.pricing.comparison.common.no"),
    professional: t("pages.pricing.comparison.common.no"),
    business: t("pages.pricing.comparison.common.no"),
    enterprise: t("pages.pricing.comparison.common.yes"),
  },
])
</script>

<template>
  <div class="mx-auto my-32 grid max-w-6xl gap-10">
    <div class="space-y-6 text-center">
      <h2 class="font-display text-6xl font-bold">
        {{ t("pages.pricing.title") }}
      </h2>
      <p class="text-secondary-foreground">
        {{ t("pages.pricing.subtitle") }}
      </p>
    </div>
    <div class="px-8 py-4">
      <Tabs v-model="activeBillingDuration" class="grid w-full gap-10">
        <TabsList class="bg-input/50 h-control! mx-auto p-0">
          <TabsTrigger
            v-for="item in billingDuration"
            :key="item.value"
            :value="item.value"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ item.title }}
          </TabsTrigger>
        </TabsList>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
          <Card v-for="card in pricingPlans" :key="card.id">
            <CardHeader>
              <CardTitle
                class="text-2xl leading-tight font-semibold tracking-tight"
              >
                {{ card.title }}
              </CardTitle>
              <CardDescription>
                {{
                  activeBillingDuration === "monthly"
                    ? card.monthlyPrice
                    : card.annualPrice
                }}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul class="flex flex-col gap-5">
                <li
                  v-for="feature in card.overview"
                  :key="feature"
                  class="flex items-start gap-3"
                >
                  <IconCircleCheck />
                  <p class="leading-loose first-line:leading-none">
                    {{ feature }}
                  </p>
                </li>
              </ul>
            </CardContent>
            <CardFooter class="mt-auto grid">
              <Button
                :disabled="isActionDisabled(card.id)"
                @click="handlePlanAction(card.id)"
              >
                <Spinner v-if="actionLoadingPlanId === card.id" />
                {{ getActionLabel(card.id) }}
              </Button>
            </CardFooter>
          </Card>
        </div>
      </Tabs>
    </div>
    <div class="px-8 py-4">
      <div class="overflow-x-auto">
        <!-- table-fixed caps each column at 1/5, so cells must wrap: TableCell's
           default nowrap would spill long values into the next column. Top-
           aligned so wrapped lists in one row start on the same line. -->
        <Table class="table-fixed [&_td]:align-top [&_td]:whitespace-normal">
          <TableHeader>
            <TableRow>
              <TableHead> {{ t("pages.pricing.feature") }} </TableHead>
              <TableHead
                v-for="plan in pricingPlans"
                :key="plan.id"
                class="text-lg font-semibold tracking-tight"
              >
                {{ plan.title }}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="plan in comparisonPlans" :key="plan.feature">
              <TableCell>
                {{ plan.feature }}
              </TableCell>
              <TableCell>
                {{ plan.personal }}
              </TableCell>
              <TableCell>
                {{ plan.professional }}
              </TableCell>
              <TableCell>
                {{ plan.business }}
              </TableCell>
              <TableCell>
                {{ plan.enterprise }}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>
  </div>
</template>
