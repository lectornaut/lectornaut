<script lang="ts" setup>
import { settingsPlans } from "@/helpers/defaults"
import type {
  BillingCatalog,
  BillingInterval,
  BillingPlanKey,
} from "@/composables/useFunctions"

interface Props {
  selectedPlanKey: BillingPlanKey | null
  selectedInterval: BillingInterval | null
  hasActivePlan: boolean
  activePlanKey: BillingPlanKey | null
  activeInterval: BillingInterval | null
  billingStatus: string | null
  canManageBilling: boolean
  isPricingLoading: boolean
  billingCatalog: BillingCatalog | null
  seatCount: number
}

const props = defineProps<Props>()

const emit = defineEmits<{
  "update:selectedPlanKey": [value: BillingPlanKey | null]
  "update:selectedInterval": [value: BillingInterval | null]
}>()

const { t } = useI18n()

// Same plan copy + highlights as Settings → Plans (single source).
const planOptions = settingsPlans

const selectedPlanKeyModel = computed({
  get: () => props.selectedPlanKey,
  set: (value: BillingPlanKey | null) => emit("update:selectedPlanKey", value),
})

const selectedIntervalModel = computed({
  get: () => props.selectedInterval,
  set: (value: BillingInterval | null) =>
    emit("update:selectedInterval", value),
})

const activePlanLabel = computed(() => {
  if (!props.activePlanKey) return t("pages.welcome.plans.noActivePlan")
  return `${props.activePlanKey[0].toUpperCase()}${props.activePlanKey.slice(1)}`
})

const activeIntervalLabel = computed(() => {
  if (props.activeInterval === "year") return t("pages.welcome.plans.annual")
  if (props.activeInterval === "month") return t("pages.welcome.plans.monthly")
  return t("pages.welcome.plans.notAvailable")
})

const statusLabel = computed(
  () => props.billingStatus ?? t("pages.welcome.plans.notAvailable")
)

const disableInputs = computed(() => !props.canManageBilling)

const normalizedSeatCount = computed(() => Math.max(1, props.seatCount || 1))
const seatCountLabel = computed(() =>
  t("pages.welcome.plans.seatCount", { count: normalizedSeatCount.value })
)

const formatCurrencyAmount = (
  amountInMinorUnits: number,
  currency: string
): string => {
  const currencyCode = currency.toUpperCase()
  const amount = amountInMinorUnits / 100
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currencyCode}`
  }
}

const getPriceLabel = (planKey: BillingPlanKey, interval: BillingInterval) => {
  const price = props.billingCatalog?.[planKey]?.[interval]
  if (!price?.currency || typeof price.unitAmount !== "number") {
    return props.isPricingLoading
      ? t("states.loading")
      : t("pages.welcome.plans.unavailable")
  }

  return formatCurrencyAmount(price.unitAmount, price.currency)
}

// Price cards follow the chosen term; monthly until one is picked.
const displayInterval = computed<BillingInterval>(
  () => props.selectedInterval ?? "month"
)

const getTotalPriceLabel = (
  planKey: BillingPlanKey,
  interval: BillingInterval
) => {
  const price = props.billingCatalog?.[planKey]?.[interval]
  if (!price?.currency || typeof price.unitAmount !== "number") {
    return props.isPricingLoading
      ? t("states.loading")
      : t("pages.welcome.plans.unavailable")
  }

  return formatCurrencyAmount(
    price.unitAmount * normalizedSeatCount.value,
    price.currency
  )
}
</script>

<template>
  <FieldGroup>
    <Alert v-if="hasActivePlan">
      <AlertDescription>
        {{
          t("pages.welcome.plans.activeSummary", {
            plan: activePlanLabel,
            interval: activeIntervalLabel,
            status: statusLabel,
          })
        }}
        &middot;
        {{
          t("pages.welcome.plans.quantitySummary", { seats: seatCountLabel })
        }}
      </AlertDescription>
    </Alert>
    <Alert v-else-if="!canManageBilling">
      <AlertDescription>
        {{ t("pages.welcome.plans.noPermission") }}
      </AlertDescription>
    </Alert>

    <FieldSet>
      <FieldLegend variant="label">
        {{ t("settings.plans.subscriptionTerm.label") }}
      </FieldLegend>
      <FieldDescription>
        {{ t("settings.plans.subscriptionTerm.description") }}
      </FieldDescription>
      <RadioGroup
        :model-value="selectedIntervalModel"
        :disabled="disableInputs"
        class="grid grid-cols-2 gap-2"
        @update:model-value="
          (value) => (selectedIntervalModel = value as BillingInterval | null)
        "
      >
        <FieldLabel
          v-for="option in [
            {
              id: 'month',
              title: t('settings.plans.subscriptionTerm.monthly'),
              description: t('pages.welcome.plans.monthlyDescription'),
            },
            {
              id: 'year',
              title: t('settings.plans.subscriptionTerm.annually'),
              description: t('pages.welcome.plans.annualDescription'),
            },
          ]"
          :key="option.id"
          :for="`onboarding-plan-interval-${option.id}`"
          class="bg-secondary/50 has-data-checked:bg-secondary has-data-checked:border-primary/60"
        >
          <Field orientation="horizontal">
            <RadioGroupItem
              :id="`onboarding-plan-interval-${option.id}`"
              :value="option.id"
            />
            <FieldContent>
              <FieldTitle>{{ option.title }}</FieldTitle>
              <FieldDescription>{{ option.description }}</FieldDescription>
            </FieldContent>
          </Field>
        </FieldLabel>
      </RadioGroup>
    </FieldSet>

    <FieldSet class="@container">
      <FieldLegend variant="label">
        {{ t("settings.plans.subscriptionPlan.label") }}
      </FieldLegend>
      <FieldDescription>
        {{ t("settings.plans.subscriptionPlan.description") }}
      </FieldDescription>
      <!-- Cards stretch to the row's height and pin the price block to the
           bottom, so prices line up whatever the highlight count. -->
      <RadioGroup
        :model-value="selectedPlanKeyModel"
        :disabled="disableInputs"
        class="grid grid-cols-1 gap-2 @xl:grid-cols-2 @3xl:grid-cols-4"
        @update:model-value="
          (value) => (selectedPlanKeyModel = value as BillingPlanKey | null)
        "
      >
        <FieldLabel
          v-for="plan in planOptions"
          :key="plan.id"
          :for="`onboarding-plan-${plan.id}`"
          class="bg-secondary/50 has-data-checked:bg-secondary has-data-checked:border-primary/60 h-full"
        >
          <Field class="h-full">
            <div class="flex items-start justify-between gap-3">
              <FieldContent>
                <FieldTitle>{{ t(plan.titleKey) }}</FieldTitle>
                <FieldDescription>{{
                  t(plan.descriptionKey)
                }}</FieldDescription>
              </FieldContent>
              <RadioGroupItem
                :id="`onboarding-plan-${plan.id}`"
                :value="plan.id"
                class="mt-px"
              />
            </div>
            <ul
              class="text-muted-foreground marker:text-muted-foreground/60 list-outside list-disc space-y-1 pl-4 text-sm"
            >
              <li v-for="highlight in plan.highlights" :key="highlight">
                {{ highlight }}
              </li>
            </ul>
            <div class="mt-auto pt-2">
              <p class="text-lg font-semibold tabular-nums">
                {{ getPriceLabel(plan.id, displayInterval) }}
                <span class="text-muted-foreground text-sm font-normal">
                  {{
                    displayInterval === "year"
                      ? t("pages.welcome.plans.perSeatYear")
                      : t("pages.welcome.plans.perSeatMonth")
                  }}
                </span>
              </p>
              <p class="text-muted-foreground text-xs tabular-nums">
                {{
                  t("pages.welcome.plans.totalFor", {
                    total: getTotalPriceLabel(plan.id, displayInterval),
                    seats: seatCountLabel,
                  })
                }}
              </p>
            </div>
          </Field>
        </FieldLabel>
      </RadioGroup>
    </FieldSet>
  </FieldGroup>
</template>
