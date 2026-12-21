import {
  embedWidthFraction,
  normalizeEmbedAlign,
  type EmbedAlign,
} from "@lectornaut/shared/embed"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

/** A top-level embed's share of the column, or null when it can't share a row. */
const rowFraction = (node: ProseMirrorNode) => {
  if (node.type.name !== "embed") return null
  const fraction = embedWidthFraction(node.attrs.width)
  return fraction > 0 && fraction < 1 ? fraction : null
}

export type EmbedRow = { positions: number[]; fraction: number }

/**
 * Adjacent narrow top-level embeds, packed greedily into rows the way the
 * browser wraps them: an embed joins the row while the fractions fit in 1.
 * Only rows of two or more; a lone narrow embed keeps its own line.
 */
export const embedRows = (doc: ProseMirrorNode): EmbedRow[] => {
  const rows: EmbedRow[] = []
  let row: EmbedRow | null = null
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

const ROW_SHIFT: Record<EmbedAlign, number> = {
  left: 0,
  center: 0.5,
  right: 1,
}

/**
 * Marks each row's embeds (`is-in-row`) and gives the first one the share
 * of the leftover space that puts the row at its alignment (`--row-shift`,
 * in units of the leftover; TextEditor.vue turns it into a margin).
 */
export const embedRowsPlugin = () =>
  new Plugin({
    key: new PluginKey("embedRows"),
    props: {
      decorations: ({ doc }) => {
        const decorations: Decoration[] = []
        for (const row of embedRows(doc)) {
          const first = doc.nodeAt(row.positions[0])
          const align = normalizeEmbedAlign(first?.attrs.align)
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
