import { mergeAttributes } from "@tiptap/core"
import Image from "@tiptap/extension-image"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

type ImageAlignment = "left" | "center" | "right"

/** null = no alignment: the image sits at the start, like unaligned text. */
const normalizeAlign = (value: unknown): ImageAlignment | null =>
  value === "left" || value === "right" || value === "center" ? value : null

const normalizeWidth = (value: unknown): string => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return `${value}px`
  }

  if (typeof value === "string" && value.trim().length) {
    return value.trim()
  }

  return "100%"
}

/** A top-level image's share of the column, or null when it can't share a row. */
const rowFraction = (node: ProseMirrorNode) => {
  if (node.type.name !== "image") return null
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(normalizeWidth(node.attrs.width))
  const fraction = percent ? Number(percent[1]) / 100 : 1
  return fraction > 0 && fraction < 1 ? fraction : null
}

export type ImageRow = { positions: number[]; fraction: number }

/**
 * Adjacent narrow top-level images, packed greedily into rows the way the
 * browser wraps them: an image joins the row while the fractions fit in 1.
 * Only rows of two or more; a lone narrow image keeps its own line.
 */
export const imageRows = (doc: ProseMirrorNode): ImageRow[] => {
  const rows: ImageRow[] = []
  let row: ImageRow | null = null
  doc.forEach((node, offset) => {
    const fraction = rowFraction(node)
    if (fraction === null) {
      row = null
    } else if (row && row.fraction + fraction <= 1.0001) {
      row.positions.push(offset)
      row.fraction += fraction
    } else {
      row = { positions: [offset], fraction }
      rows.push(row)
    }
  })
  return rows.filter((r) => r.positions.length > 1)
}

const ROW_SHIFT: Record<ImageAlignment, number> = {
  left: 0,
  center: 0.5,
  right: 1,
}

/**
 * Marks each row's images (`is-in-row`) and gives the first one the share
 * of the leftover space that puts the row at its alignment (`--row-shift`,
 * in units of the leftover; TextEditor.vue turns it into a margin).
 */
const imageRowsPlugin = () =>
  new Plugin({
    key: new PluginKey("imageRows"),
    props: {
      decorations: ({ doc }) => {
        const decorations: Decoration[] = []
        for (const row of imageRows(doc)) {
          const first = doc.nodeAt(row.positions[0])
          const align = normalizeAlign(first?.attrs.align)
          const shift = (align ? ROW_SHIFT[align] : 0) * (1 - row.fraction)
          row.positions.forEach((pos, index) => {
            const size = doc.nodeAt(pos)?.nodeSize ?? 1
            decorations.push(
              Decoration.node(
                pos,
                pos + size,
                index === 0
                  ? {
                      class: "is-in-row is-row-start",
                      style: `--row-shift:${shift}`,
                    }
                  : { class: "is-in-row" }
              )
            )
          })
        }
        return DecorationSet.create(doc, decorations)
      },
    },
  })

export const RichImage = Image.extend({
  name: "image",

  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        parseHTML: (element) =>
          normalizeAlign(element.getAttribute("data-align")),
        renderHTML: (attributes) => {
          const align = normalizeAlign(attributes.align)
          return align ? { "data-align": align } : {}
        },
      },
      width: {
        default: "100%",
        parseHTML: (element) =>
          normalizeWidth(element.getAttribute("data-width")),
        renderHTML: (attributes) => ({
          "data-width": normalizeWidth(attributes.width),
        }),
      },
      caption: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-caption"),
        renderHTML: (attributes) =>
          attributes.caption
            ? { "data-caption": String(attributes.caption) }
            : {},
      },
    }
  },

  // HTMLAttributes already holds each attribute's rendered form
  // (data-align / data-width), so read the node's own values. Alignment is
  // CSS on [data-align]; a % width also exposes its fraction so images in a
  // row (imageRowsPlugin) can size themselves around the gap.
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), imageRowsPlugin()]
  },

  renderHTML({ node, HTMLAttributes }) {
    const width = normalizeWidth(node.attrs.width)
    const percent = /^(\d+(?:\.\d+)?)%$/.exec(width)?.[1]
    const style = percent
      ? `width:${width};--image-fraction:${Number(percent) / 100}`
      : `width:${width}`

    return [
      "img",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        style,
        class: "editor-image-node",
      }),
    ]
  },
})
