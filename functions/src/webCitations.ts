/**
 * Turns a Gemini Google-Search-grounded response into an answer with inline
 * numbered citations plus the source list those numbers point into.
 *
 * Pure (no Genkit/Firebase runtime imports) so it runs under `node --test`.
 *
 * Gemini reports `groundingSupports`: answer segments (start/end offsets in
 * UTF-8 BYTES of the response part) and the `groundingChunks` indices backing
 * each. We append a markdown link per backing source after each segment:
 * `[2](url "title")`. The link title carries the source's title so the chat
 * can show it on hover without looking the tool output up again; the model
 * relaying the answer is told to keep the markers.
 *
 * Everything is best-effort: a shape mismatch, a multi-part response (offsets
 * are per part) or a segment whose bytes don't match its text drops that
 * citation, never the answer.
 */

export interface WebSource {
  title: string
  url: string
}

interface GroundingShape {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: unknown }> }
    groundingMetadata?: {
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>
      groundingSupports?: Array<{
        segment?: { startIndex?: number; endIndex?: number; text?: string }
        groundingChunkIndices?: number[]
      }>
    }
  }>
}

/** Markdown-link-safe: no whitespace or parens in the URL, no quotes in the title. */
const linkable = (url: string) => /^https?:\/\/[^\s()<>]+$/.test(url)
const titleText = (title: string) =>
  title.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim()

export function citeGroundedAnswer(
  text: string,
  custom: unknown,
  maxSources: number
): { answer: string; sources: WebSource[] } {
  const candidate = (custom as GroundingShape | undefined)?.candidates?.[0]
  const meta = candidate?.groundingMetadata
  const chunks = meta?.groundingChunks ?? []

  // Dedupe + cap sources; remember each chunk's 1-based citation number.
  const sources: WebSource[] = []
  const numberOfChunk = new Map<number, number>()
  const numberOfUrl = new Map<string, number>()
  chunks.forEach((chunk, index) => {
    const url = chunk.web?.uri
    if (typeof url !== "string" || !url) return
    let n = numberOfUrl.get(url)
    if (n === undefined) {
      if (sources.length >= maxSources) return
      const title =
        typeof chunk.web?.title === "string" && chunk.web.title
          ? chunk.web.title
          : url
      sources.push({ title, url })
      n = sources.length
      numberOfUrl.set(url, n)
    }
    numberOfChunk.set(index, n)
  })

  // Offsets index one part; with several text parts we can't place them.
  const textParts = (candidate?.content?.parts ?? []).filter(
    (p) => typeof p.text === "string"
  )
  if (textParts.length !== 1) return { answer: text.trim(), sources }

  const bytes = Buffer.from(text, "utf8")
  const markersAt = new Map<number, Set<number>>()
  for (const support of meta?.groundingSupports ?? []) {
    const start = support.segment?.startIndex ?? 0
    const end = support.segment?.endIndex
    if (typeof end !== "number" || end <= start || end > bytes.length) continue
    const expected = support.segment?.text
    if (
      typeof expected === "string" &&
      bytes.subarray(start, end).toString("utf8") !== expected
    ) {
      continue
    }
    for (const chunkIndex of support.groundingChunkIndices ?? []) {
      const n = numberOfChunk.get(chunkIndex)
      if (n === undefined || !linkable(sources[n - 1].url)) continue
      const set = markersAt.get(end) ?? new Set<number>()
      set.add(n)
      markersAt.set(end, set)
    }
  }
  if (markersAt.size === 0) return { answer: text.trim(), sources }

  // Splice from the end so earlier byte offsets stay valid.
  const pieces: Buffer[] = []
  let cursor = bytes.length
  for (const end of [...markersAt.keys()].sort((a, b) => b - a)) {
    const links = [...markersAt.get(end)!]
      .sort((a, b) => a - b)
      .map((n) => {
        const s = sources[n - 1]
        return `[${n}](${s.url} "${titleText(s.title)}")`
      })
      .join("")
    pieces.unshift(
      Buffer.from(` ${links}`, "utf8"),
      bytes.subarray(end, cursor)
    )
    cursor = end
  }
  pieces.unshift(bytes.subarray(0, cursor))
  return { answer: Buffer.concat(pieces).toString("utf8").trim(), sources }
}
