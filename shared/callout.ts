/**
 * Callout: a set-off box of blocks for a note or aside. Lives in `shared/` so
 * the editor and the markdown converter use one definition; in markdown it
 * reads and writes as a `:::callout ... :::` block, with a non-default tone
 * as `:::callout {tone="warning"}`.
 */
import { createBlockMarkdownSpec, mergeAttributes, Node } from "@tiptap/core"

/** Tones in picker order; the first is the default. */
export const CALLOUT_TONES = [
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
] as const
export type CalloutTone = (typeof CALLOUT_TONES)[number]

const DEFAULT_TONE: CalloutTone = "neutral"
const toTone = (value: unknown): CalloutTone =>
  CALLOUT_TONES.includes(value as CalloutTone)
    ? (value as CalloutTone)
    : DEFAULT_TONE

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      tone: {
        default: DEFAULT_TONE,
        parseHTML: (element) => toTone(element.getAttribute("data-tone")),
        renderHTML: ({ tone }) => ({ "data-tone": toTone(tone) }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "callout" }),
      0,
    ]
  },

  ...createBlockMarkdownSpec({
    nodeName: "callout",
    content: "block",
    allowedAttributes: ["tone"],
    // Only a non-default tone is worth writing: a plain `:::callout`.
    serializeAttributes: ({ tone }) =>
      tone && tone !== DEFAULT_TONE ? `tone="${toTone(tone)}"` : "",
    parseAttributes: (attrs) => ({
      tone: toTone(/tone="([^"]*)"/.exec(attrs)?.[1]),
    }),
  }),
})
