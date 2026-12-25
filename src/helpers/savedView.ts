/**
 * How a list or tree was last set up (sort, grouping, filters, open folders),
 * kept on this device per account and workspace.
 */
export interface ViewScope {
  uid: string | undefined
  teamId: string | null | undefined
  workspaceId: string | null | undefined
}

/** Null until the account and workspace are known. */
export const savedViewKey = (
  name: string,
  { uid, teamId, workspaceId }: ViewScope
): string | null =>
  uid && teamId && workspaceId
    ? `view.${name}.${JSON.stringify([uid, teamId, workspaceId])}`
    : null

export const readSavedView = <T>(key: string | null): T | null => {
  if (!key) return null
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T | null
  } catch {
    return null
  }
}

export const writeSavedView = (key: string | null, view: unknown): void => {
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify(view))
  } catch (error) {
    // Storage is full or blocked: the view still works, it just isn't kept.
    console.warn("[savedView] failed to save:", error)
  }
}
