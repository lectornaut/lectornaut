/**
 * localStorage entries holding one account's private text (chat titles, unsent
 * messages). `authStore` drops them on a confirmed sign-out, so the next person
 * on this browser can't read them.
 */
export const CHAT_PANEL_SELECTIONS_KEY = "chat-panel-selections"
export const CHAT_DRAFTS_KEY = "chat-drafts"

export function clearAccountStorage(): void {
  localStorage.removeItem(CHAT_PANEL_SELECTIONS_KEY)
  localStorage.removeItem(CHAT_DRAFTS_KEY)
}
