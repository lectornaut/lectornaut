import { minuteToTime, zonedTimeLabel } from "@/helpers/workflowSchedule"
import type { IWorkflow } from "@/types/domain"
import { useI18n } from "vue-i18n"

/** One line saying when a workflow runs, e.g. "Weekly · Mon 09:00". */
export function useWorkflowTriggerSummary() {
  const { t, locale } = useI18n()

  // 1970-01-04 was a Sunday.
  const dayName = (dayOfWeek: number): string =>
    new Intl.DateTimeFormat(locale.value, {
      weekday: "short",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(1970, 0, 4 + dayOfWeek)))

  return ({ trigger }: Pick<IWorkflow, "trigger">): string => {
    if (trigger.type === "manual") return t("settings.workflows.triggerManual")
    if (trigger.type === "event")
      return t("settings.workflows.triggerEvent", { scope: trigger.scope })
    const { schedule } = trigger
    if (schedule.type === "interval")
      return t("settings.workflows.everyHours", { n: schedule.everyHours })
    const time = zonedTimeLabel(
      minuteToTime(schedule.atMinute),
      schedule.timeZone
    )
    return schedule.type === "daily"
      ? t("settings.workflows.daily", { time })
      : t("settings.workflows.weekly", {
          day: dayName(schedule.dayOfWeek),
          time,
        })
  }
}
