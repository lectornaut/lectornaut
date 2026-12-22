/**
 * Per-team LLM token/cost metering + monthly budget enforcement.
 *
 * Every agent turn (interactive chat OR a headless Workflows run) is metered
 * by the response-side `meteringMiddleware` (genkitMiddleware.ts), which calls
 * `incrementTeamTokenUsage` with the turn's model and input/output token
 * counts. Usage accumulates in `teams/{teamId}/usage/{YYYY-MM}`. Before a turn
 * runs, `assertWithinBudget` compares the month's token and estimated-cost
 * usage against their active caps and throws `resource-exhausted` once either
 * cap is reached — covering interactive AND autonomous runs.
 *
 * One-shot surfaces (summarize, compare, config generators, prompt-template
 * tools) pass `onUsage: meterTeamUsage(teamId, model)`; their callables gate
 * with `assertWithinBudget` too.
 */

import { FieldValue } from "firebase-admin/firestore"
import * as logger from "firebase-functions/logger"
import { HttpsError } from "firebase-functions/v2/https"
import {
  estimateTokenCostUsd,
  getPlanTokenAllowance,
  type PlanKey,
} from "./billingConfig.js"
import {
  MONTHLY_COST_CAP_MIN_CENTS,
  effectivePlanKey,
  resolveEffectiveTokenAllowance,
} from "./domain.js"
import { db } from "./firebase.js"

/** Calendar-month bucket key (UTC), e.g. "2026-05". */
export function currentUsageMonthKey(now: Date = new Date()): string {
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, "0")
  return `${year}-${month}`
}

function usageDocRef(
  teamId: string,
  monthKey: string = currentUsageMonthKey()
) {
  return db.doc(`teams/${teamId}/usage/${monthKey}`)
}

/**
 * Add a turn's token counts to the team's current-month usage doc. Uses atomic
 * `FieldValue.increment` so concurrent turns don't clobber each other.
 * Fire-and-forget by contract: callers `void` it, and any failure is logged
 * rather than thrown — metering must never break or delay a chat turn.
 */
export function incrementTeamTokenUsage(
  teamId: string,
  model: string | null | undefined,
  inputTokens: number,
  outputTokens: number
): Promise<void> {
  const write = recordTeamTokenUsage(teamId, model, inputTokens, outputTokens)
  pendingUsageWrites.add(write)
  void write.finally(() => pendingUsageWrites.delete(write))
  return write
}

/** `onUsage` callback that meters one generation against the team's budget. */
export const meterTeamUsage =
  (teamId: string, model: string) =>
  (u: { inputTokens: number; outputTokens: number }): void =>
    void incrementTeamTokenUsage(teamId, model, u.inputTokens, u.outputTokens)

/**
 * Usage writes are fire-and-forget during a turn, but Cloud Functions may
 * freeze the instance once the response is sent; handlers await this first.
 */
const pendingUsageWrites = new Set<Promise<void>>()
export async function flushUsageWrites(): Promise<void> {
  await Promise.allSettled([...pendingUsageWrites])
}

async function recordTeamTokenUsage(
  teamId: string,
  model: string | null | undefined,
  inputTokens: number,
  outputTokens: number
): Promise<void> {
  const input = Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0
  const output = Number.isFinite(outputTokens) ? Math.max(0, outputTokens) : 0
  if (input === 0 && output === 0) return
  const estimatedCostUsd = estimateTokenCostUsd(model, input, output)
  const monthKey = currentUsageMonthKey()
  try {
    await usageDocRef(teamId, monthKey).set(
      {
        month: monthKey,
        inputTokens: FieldValue.increment(input),
        outputTokens: FieldValue.increment(output),
        totalTokens: FieldValue.increment(input + output),
        estimatedCostUsd: FieldValue.increment(estimatedCostUsd),
        turnCount: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
  } catch (err) {
    logger.warn("[usageMetering] failed to record token usage", {
      teamId,
      monthKey,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
  }
}

export interface TeamUsageBudget {
  planKey: PlanKey
  /** Plan allowance in total tokens; `Infinity` for unlimited plans. */
  allowance: number
  /** Total tokens consumed this month. */
  used: number
  /** Tokens left before the cap; `Infinity` for unlimited plans. */
  remaining: number
  unlimited: boolean
  /** Estimated USD cost accumulated this month. */
  estimatedCostUsd: number
  /** Configured monthly estimated-cost cap in USD; `Infinity` when unset. */
  costAllowanceUsd: number
  /** Estimated USD cost remaining before the optional cost cap. */
  costRemainingUsd: number
  costLimited: boolean
  /** `teams/{t}.usageExhaustedMonth` — the member-readable "limit hit" flag. */
  usageExhaustedMonth: string | null
}

/** Read a team's plan allowance + this month's usage. */
export async function getTeamUsageAndBudget(
  teamId: string
): Promise<TeamUsageBudget> {
  const [teamSnap, usageSnap, agentCfgSnap] = await Promise.all([
    db.doc(`teams/${teamId}`).get(),
    usageDocRef(teamId).get(),
    // Read the raw doc rather than importing botAgentConfig.ts (which
    // imports bot.ts, which imports this file) — avoids a load-order cycle.
    db.doc(`teams/${teamId}/settings/agent`).get(),
  ])
  const planKey: PlanKey =
    effectivePlanKey(teamSnap.data()?.billing) ?? "personal"
  const planAllowance = getPlanTokenAllowance(planKey)
  // Team-set soft cap (Settings → Usage). Only ever LOWERS the plan allowance.
  const teamCap = agentCfgSnap.data()?.monthlyTokenCap
  const rawAllowance = resolveEffectiveTokenAllowance(planAllowance, teamCap)
  const unlimited = rawAllowance < 0
  const used = Number(usageSnap.data()?.totalTokens ?? 0)
  const estimatedCostUsd = Number(usageSnap.data()?.estimatedCostUsd ?? 0)
  const rawCostCapCents = agentCfgSnap.data()?.monthlyCostCapCents
  const costAllowanceUsd =
    typeof rawCostCapCents === "number" &&
    Number.isFinite(rawCostCapCents) &&
    rawCostCapCents >= MONTHLY_COST_CAP_MIN_CENTS
      ? rawCostCapCents / 100
      : Number.POSITIVE_INFINITY
  const costRemainingUsd = Math.max(0, costAllowanceUsd - estimatedCostUsd)
  const allowance = unlimited ? Number.POSITIVE_INFINITY : rawAllowance
  const remaining = unlimited
    ? Number.POSITIVE_INFINITY
    : Math.max(0, rawAllowance - used)
  return {
    planKey,
    allowance,
    used,
    remaining,
    unlimited,
    estimatedCostUsd,
    costAllowanceUsd,
    costRemainingUsd,
    costLimited: Number.isFinite(costAllowanceUsd),
    usageExhaustedMonth:
      (teamSnap.data()?.usageExhaustedMonth as string | undefined) ?? null,
  }
}

export const isBudgetExhausted = (b: TeamUsageBudget): boolean =>
  (!b.unlimited && b.remaining <= 0) ||
  (b.costLimited && b.estimatedCostUsd >= b.costAllowanceUsd)

/**
 * Members can't read `usage/{month}` (admin-only), so the gate mirrors its
 * verdict onto the team doc as `usageExhaustedMonth`. The chat's usage counter
 * shows members a "Request more usage" action off it. Stamped when a turn is refused,
 * cleared on the next admitted turn (cap raised / plan upgraded); a stale month
 * key is ignored client-side, so the monthly reset needs no write.
 * Best-effort: a failed flag write must never change the gate's verdict.
 */
async function syncExhaustedFlag(
  teamId: string,
  current: string | null,
  next: string | null
): Promise<void> {
  if (current === next) return
  try {
    await db.doc(`teams/${teamId}`).update({
      usageExhaustedMonth: next ?? FieldValue.delete(),
    })
  } catch (err) {
    logger.warn("[usageMetering] exhausted-flag write failed", { teamId, err })
  }
}

/**
 * Hard-cap gate: throw `resource-exhausted` when a team has consumed its
 * monthly token allowance. Called before every metered turn (interactive +
 * Workflows), so both inherit the same ceiling.
 */
export async function assertWithinBudget(teamId: string): Promise<void> {
  const budget = await getTeamUsageAndBudget(teamId)
  const {
    used,
    allowance,
    planKey,
    estimatedCostUsd,
    costAllowanceUsd,
    costLimited,
  } = budget
  if (!isBudgetExhausted(budget)) {
    await syncExhaustedFlag(teamId, budget.usageExhaustedMonth, null)
    return
  }
  await syncExhaustedFlag(
    teamId,
    budget.usageExhaustedMonth,
    currentUsageMonthKey()
  )
  if (costLimited && estimatedCostUsd >= costAllowanceUsd) {
    throw new HttpsError(
      "resource-exhausted",
      `This team has reached its monthly estimated AI cost limit ` +
        `($${estimatedCostUsd.toFixed(2)} / $${costAllowanceUsd.toFixed(2)}). ` +
        `It resets at the start of next month — lower usage or raise the ` +
        `cost cap in Settings → Usage.`
    )
  }
  throw new HttpsError(
    "resource-exhausted",
    `This team has reached its monthly AI usage limit ` +
      `(${used.toLocaleString()} / ${allowance.toLocaleString()} tokens on the ` +
      `${planKey} plan). It resets at the start of next month — raise the ` +
      `team cap in Settings → Usage or upgrade the plan for a higher limit.`
  )
}
