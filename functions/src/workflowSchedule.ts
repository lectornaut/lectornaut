/**
 * When a scheduled workflow runs next. Daily and weekly schedules are a wall
 * clock time in a named time zone, so they keep their local time when daylight
 * saving starts or ends.
 */

import { z } from "zod"

const isTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** An IANA time zone name, e.g. `Europe/Paris`. */
export const timeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isTimeZone, "Unknown time zone.")

const atMinute = z.number().int().min(0).max(1439)

/** Structured schedule presets (no cron dependency). */
export const scheduleSchema = z.discriminatedUnion("type", [
  // Every N hours from the moment it's saved.
  z.object({
    type: z.literal("interval"),
    everyHours: z.number().int().min(1).max(720),
  }),
  // Daily at a local minute-of-day (0–1439).
  z.object({
    type: z.literal("daily"),
    atMinute,
    timeZone: timeZoneSchema,
  }),
  // Weekly on a local weekday (0=Sun) at a local minute-of-day.
  z.object({
    type: z.literal("weekly"),
    dayOfWeek: z.number().int().min(0).max(6),
    atMinute,
    timeZone: timeZoneSchema,
  }),
])
export type WorkflowSchedule = z.infer<typeof scheduleSchema>

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** The zone's wall clock at `ms`, written as if it were UTC. */
function wallClockMs(ms: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(ms)
      .map(({ type, value }) => [type, Number(value)])
  )
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!
  )
}

/**
 * The instant a wall clock time happens. A time that happens twice (clocks go
 * back) is its first occurrence; one that is skipped (clocks go forward) moves
 * on by the length of the gap.
 */
function instantOf(wallMs: number, timeZone: string): number {
  // `wallMs` is within a day of the real instant, so these two sit on either
  // side of any clock change that could affect it.
  const before = wallMs - DAY_MS
  const after = wallMs + DAY_MS
  const early = wallMs - (wallClockMs(before, timeZone) - before)
  const late = wallMs - (wallClockMs(after, timeZone) - after)
  if (wallClockMs(early, timeZone) === wallMs) return early
  if (wallClockMs(late, timeZone) === wallMs) return late
  return early
}

/** Next fire time (epoch ms) after `fromMs`. */
export function computeNextRunMs(
  schedule: WorkflowSchedule,
  fromMs: number
): number {
  if (schedule.type === "interval") {
    return fromMs + schedule.everyHours * HOUR_MS
  }
  const { atMinute, timeZone } = schedule
  const today = new Date(wallClockMs(fromMs, timeZone))
  // Date.UTC normalizes day and minute overflow.
  const wallAt = (dayOffset: number) =>
    Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + dayOffset,
      0,
      atMinute
    )
  const step = schedule.type === "weekly" ? 7 : 1
  const first =
    schedule.type === "weekly"
      ? (schedule.dayOfWeek - today.getUTCDay() + 7) % 7
      : 0
  const next = instantOf(wallAt(first), timeZone)
  return next > fromMs ? next : instantOf(wallAt(first + step), timeZone)
}
