import type {
  BillingInterval,
  BillingPlanKey,
} from "@/composables/useFunctions"
import { useBillingStore } from "@/stores/billingStore"
import { storeToRefs } from "pinia"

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

/** Public plan prices from the live billing catalog (home + pricing pages). */
export const usePlanPrices = () => {
  const billingStore = useBillingStore()
  void billingStore.ensureCatalogLoaded()
  const { catalog, isCatalogLoading } = storeToRefs(billingStore)

  /** e.g. "$20/seat/mo"; null while loading or when the plan has no price. */
  const getPlanPrice = (
    planId: BillingPlanKey,
    interval: BillingInterval
  ): string | null => {
    const price = catalog.value?.[planId]?.[interval]
    if (!price?.currency || typeof price.unitAmount !== "number") return null

    const suffix = interval === "month" ? "/seat/mo" : "/seat/yr"
    return `${formatCurrencyAmount(price.unitAmount, price.currency)}${suffix}`
  }

  return { getPlanPrice, isLoading: isCatalogLoading }
}
