/**
 * Minimal line diff for showing an agent's doc edit in chat.
 *
 * Common prefix/suffix are trimmed, then an LCS runs over the changed middle.
 * ponytail: past MAX_CELLS (middle lines × middle lines) it falls back to
 * "every old middle line removed, every new one added": still correct, just
 * not minimal. Swap in a Myers diff if huge rewrites need tight output.
 */
export interface DiffLine {
  kind: "same" | "add" | "del"
  text: string
}

const MAX_CELLS = 1_000_000

export function diffLines(before: string, after: string): DiffLine[] {
  // An empty doc has no lines (not one empty line).
  const a = before ? before.split("\n") : []
  const b = after ? after.split("\n") : []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const n = midA.length
  const m = midB.length
  const middle: DiffLine[] = []

  if (n * m > MAX_CELLS) {
    for (const text of midA) middle.push({ kind: "del", text })
    for (const text of midB) middle.push({ kind: "add", text })
  } else {
    // lcs[i][j] = LCS length of midA[i..] and midB[j..]
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i][j] =
          midA[i] === midB[j]
            ? lcs[i + 1][j + 1] + 1
            : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        middle.push({ kind: "same", text: midA[i] })
        i++
        j++
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        middle.push({ kind: "del", text: midA[i++] })
      } else {
        middle.push({ kind: "add", text: midB[j++] })
      }
    }
    while (i < n) middle.push({ kind: "del", text: midA[i++] })
    while (j < m) middle.push({ kind: "add", text: midB[j++] })
  }

  const same = (text: string): DiffLine => ({ kind: "same", text })
  return [...a.slice(0, start).map(same), ...middle, ...a.slice(endA).map(same)]
}

/**
 * Only the changed lines plus `context` unchanged lines around each; `null`
 * marks a skipped stretch between (or before/after) hunks.
 */
export function diffHunks(lines: DiffLine[], context = 2): (DiffLine | null)[] {
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((line, i) => {
    if (line.kind === "same") return
    const from = Math.max(0, i - context)
    const to = Math.min(lines.length - 1, i + context)
    for (let k = from; k <= to; k++) keep[k] = true
  })
  const out: (DiffLine | null)[] = []
  lines.forEach((line, i) => {
    if (keep[i]) out.push(line)
    else if (out.at(-1) !== null) out.push(null)
  })
  return out
}
