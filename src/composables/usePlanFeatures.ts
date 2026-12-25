import type { BillingPlanKey } from "@/composables/useFunctions"
import {
  formatPlanAuditLogRetention,
  formatPlanModelsAdded,
  formatPlanTokenAllowance,
} from "@/helpers/defaults"
import {
  PLAN_TOKEN_ALLOWANCES,
  PLAN_WORKSPACE_ALLOWANCES,
  canExportAuditLogsOnPlan,
} from "@lectornaut/shared/domain"

/**
 * Plan feature lines for the home + pricing pages, built from the same tables
 * the server enforces (shared/domain) so the copy can't promise other limits.
 */
export const usePlanFeatures = () => {
  const { t } = useI18n()

  const tokenLine = (plan: BillingPlanKey): string =>
    PLAN_TOKEN_ALLOWANCES[plan] < 0
      ? t("pages.pricing.features.aiTokensUnlimited")
      : t("pages.pricing.features.aiTokens", {
          tokens: formatPlanTokenAllowance(plan),
        })

  const modelsLine = (plan: BillingPlanKey): string =>
    plan === "personal"
      ? t("pages.pricing.features.models", {
          models: formatPlanModelsAdded(plan),
        })
      : t("pages.pricing.features.modelsAdded", {
          models: formatPlanModelsAdded(plan).slice(2),
        })

  const workspacesLine = (plan: BillingPlanKey): string =>
    PLAN_WORKSPACE_ALLOWANCES[plan] < 0
      ? t("pages.pricing.features.workspacesUnlimited")
      : t("pages.pricing.features.workspaces", PLAN_WORKSPACE_ALLOWANCES[plan])

  const auditLogsLine = (plan: BillingPlanKey): string =>
    canExportAuditLogsOnPlan(plan)
      ? t("pages.pricing.features.auditLogsExport")
      : t("pages.pricing.features.auditLogs", {
          retention: formatPlanAuditLogRetention(plan),
        })

  return { tokenLine, modelsLine, workspacesLine, auditLogsLine }
}
