/** Wall clock times and time zones of scheduled workflows. */

export const browserTimeZone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone

export const timeZoneLabel = (timeZone: string): string =>
  timeZone.replaceAll("_", " ")

/** Every zone to choose from, including `selected`. */
export const timeZoneOptions = (selected: string): string[] =>
  [...new Set([...Intl.supportedValuesOf("timeZone"), "UTC", selected])].sort()

export const minuteToTime = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`

export const timeToMinute = (time: string): number => {
  const [hours, minutes] = time.split(":").map((part) => parseInt(part, 10))
  return (hours || 0) * 60 + (minutes || 0)
}

/** "09:00", plus the zone when it isn't the reader's own. */
export const zonedTimeLabel = (time: string, timeZone: string): string =>
  timeZone === browserTimeZone() ? time : `${time} ${timeZoneLabel(timeZone)}`
