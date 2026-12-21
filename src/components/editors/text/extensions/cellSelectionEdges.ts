import { Extension } from "@tiptap/core"
import { Plugin } from "@tiptap/pm/state"
import { CellSelection, TableMap } from "@tiptap/pm/tables"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

/**
 * Tags each selected table cell with the sides that lie on the outside of the
 * selected range (`data-cell-edges="top left"`), so the editor can draw one
 * ring around the range rather than a box per cell. CSS alone can't see
 * whether the cell above or below is selected too.
 */
export const CellSelectionEdges = Extension.create({
  name: "cellSelectionEdges",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations: ({ doc, selection }) => {
            if (!(selection instanceof CellSelection)) return null
            const { $anchorCell, $headCell } = selection
            const start = $anchorCell.start(-1)
            const map = TableMap.get($anchorCell.node(-1))
            const range = map.rectBetween(
              $anchorCell.pos - start,
              $headCell.pos - start
            )
            const decorations: Decoration[] = []
            selection.forEachCell((cell, pos) => {
              // Merged cells can reach past the range, hence <= and >=.
              const rect = map.findCell(pos - start)
              const edges = [
                rect.top <= range.top && "top",
                rect.right >= range.right && "right",
                rect.bottom >= range.bottom && "bottom",
                rect.left <= range.left && "left",
              ].filter(Boolean)
              decorations.push(
                Decoration.node(pos, pos + cell.nodeSize, {
                  "data-cell-edges": edges.join(" "),
                })
              )
            })
            return DecorationSet.create(doc, decorations)
          },
        },
      }),
    ]
  },
})
