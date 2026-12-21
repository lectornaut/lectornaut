import { PluginKey } from "@tiptap/pm/state"
import type { SuggestionOptions } from "@tiptap/suggestion"
import type { Component } from "vue"
import {
  createSuggestionPanelRender,
  type SuggestionPanelState,
} from "./suggestionPanel"

/**
 * Panel wiring for the official Mention extension's `@` suggestion: who can
 * be mentioned comes from the host (team people and agents), the panel and
 * keys are the slash/emoji ones. The extension inserts the atom + a space.
 */

export interface MentionCandidate {
  id: string
  label: string
  detail?: string
  group: string
  icon?: Component
}

export type MentionPanelState = SuggestionPanelState<
  MentionCandidate & { title: string; description?: string }
>

const MAX_RESULTS = 8

export const MentionSuggestionPluginKey = new PluginKey("mentionSuggestion")

/** First-name prefix, then any word prefix, then letters in order. */
const matchRank = (label: string, query: string): number => {
  const name = label.toLowerCase()
  if (name.startsWith(query)) return 0
  if (name.split(/\s+/).some((word) => word.startsWith(query))) return 1
  let at = 0
  for (const char of query) {
    at = name.indexOf(char, at) + 1
    if (!at) return -1
  }
  return 2
}

export const createMentionSuggestion = ({
  getCandidates,
  onChange,
}: {
  getCandidates: () => MentionCandidate[]
  onChange?: (state: MentionPanelState | null) => void
}): Omit<SuggestionOptions<MentionCandidate>, "editor"> => ({
  pluginKey: MentionSuggestionPluginKey,
  items: ({ query }) => {
    const normalized = query.trim().toLowerCase()
    const candidates = getCandidates()
    if (!normalized) return candidates.slice(0, MAX_RESULTS)
    return candidates
      .map((item) => ({ item, rank: matchRank(item.label, normalized) }))
      .filter(({ rank }) => rank >= 0)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_RESULTS)
      .map(({ item }) => item)
  },
  render: createSuggestionPanelRender({
    pluginKey: MentionSuggestionPluginKey,
    toPanelItem: (item) => ({
      ...item,
      title: item.label,
      description: item.detail,
    }),
    // The extension's command reads `props` as the node attrs.
    choose: (command, item) =>
      command({ id: item.id, label: item.label } as MentionCandidate),
    hideWhenEmpty: true,
    onChange,
  }),
})
