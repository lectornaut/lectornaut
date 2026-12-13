import { parseSafe } from "@/schemas/_utils"
import type { ZodType } from "zod"

const CACHE_PREFIX = "lectornaut.cache."
interface HydrationCacheOptions<T> {
  schema?: ZodType<T>
  context?: string
}

const getStorageKey = (key: string) => CACHE_PREFIX + key

export function readHydrationCache<T>(
  key: string,
  options: HydrationCacheOptions<T> = {}
): T | null {
  if (typeof window === "undefined") return null

  const storageKey = getStorageKey(key)
  const { schema, context } = options

  try {
    const cached = localStorage.getItem(storageKey)
    if (!cached) return null

    const parsed = JSON.parse(cached) as unknown
    if (!schema) {
      return parsed as T
    }

    const validated = parseSafe(schema, parsed, context ?? `hydration:${key}`)
    if (validated !== null) {
      return validated
    }

    localStorage.removeItem(storageKey)
    return null
  } catch {
    localStorage.removeItem(storageKey)
    return null
  }
}

export function writeHydrationCache<T>(key: string, value: T | null): void {
  if (typeof window === "undefined") return

  const storageKey = getStorageKey(key)

  try {
    if (value != null) {
      localStorage.setItem(storageKey, JSON.stringify(value))
    } else {
      localStorage.removeItem(storageKey)
    }
  } catch {
    // localStorage full or unavailable — ignore
  }
}

/**
 * Clear all hydration cache entries (e.g., on logout).
 */
export function clearHydrationCache(): void {
  if (typeof window === "undefined") return

  const keysToRemove: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key?.startsWith(CACHE_PREFIX)) {
      keysToRemove.push(key)
    }
  }
  keysToRemove.forEach((key) => localStorage.removeItem(key))
}
