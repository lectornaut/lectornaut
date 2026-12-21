/**
 * Embed: the one block for anything shown by address, an image, a YouTube
 * video, a PDF, a video or audio file, or any other file (a card). An upload
 * or a link, with the same alignment, width and edit controls for every
 * kind. Lives in `shared/` so the editor and the markdown converter use one
 * definition. In markdown it reads and writes as
 * `:::embed {src="..." alt="..." name="..." type="..." align="..." width="..."} :::`,
 * and a plain `![alt](url)` image reads in as an embed too. A YouTube link's
 * `t=` / `start=` starts the player there.
 */
import {
  createAtomBlockMarkdownSpec,
  Extension,
  mergeAttributes,
  Node,
  nodePasteRule,
  parseAttributes,
} from "@tiptap/core"
import type { DOMOutputSpec } from "@tiptap/pm/model"

/** A YouTube or youtu.be link (a video, a short, a live stream or a
 *  playlist), as Tiptap's YouTube extension matches them. */
const YOUTUBE_URL =
  /^((?:https?:)?\/\/)?((?:www|m|music)\.)?((?:youtube\.com|youtu\.be|youtube-nocookie\.com))(\/(?:[\w-]+\?v=|embed\/|v\/)?)([\w-]+)(\S+)?$/

export type EmbedKind = "image" | "youtube" | "pdf" | "video" | "audio" | "file"
export type EmbedAlign = "left" | "center" | "right"

const EXTENSION_KINDS: Record<string, EmbedKind> = {
  pdf: "pdf",
  mp4: "video",
  m4v: "video",
  mov: "video",
  webm: "video",
  ogv: "video",
  "3gp": "video",
  "3g2": "video",
  mkv: "video",
  mp3: "audio",
  m4a: "audio",
  aac: "audio",
  wav: "audio",
  ogg: "audio",
  oga: "audio",
  opus: "audio",
  flac: "audio",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
}

/** The address if it's http(s), else null: an embed loads it in a frame or
 *  player and opens it, so `javascript:` and other schemes never get in.
 *  Checked where an address enters the doc and again where it renders,
 *  since collaborative and agent writes skip the parsers. */
export const safeEmbedSrc = (value: unknown): string | null => {
  if (typeof value !== "string") return null
  try {
    const url = new URL(value.trim())
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null
  } catch {
    return null
  }
}

/** The file's name from its URL: the last path segment, decoded, so a
 *  storage URL's `.../o/folder%2Freport.pdf?alt=media` gives `report.pdf`. */
export const embedFileName = (src: string): string => {
  try {
    const path = decodeURIComponent(new URL(src).pathname)
    return path.split("/").filter(Boolean).pop() ?? src
  } catch {
    return src
  }
}

/** How to show an address: a YouTube link plays in YouTube's player; a
 *  file by its MIME type when known (uploads record it), else its
 *  extension; an unknown file is a card. */
export const embedKind = (src: string, type?: string | null): EmbedKind => {
  if (YOUTUBE_URL.test(src)) return "youtube"
  if (type === "application/pdf") return "pdf"
  const major = type?.split("/")[0]
  if (major === "video" || major === "audio" || major === "image") return major
  const extension = embedFileName(src).split(".").pop()?.toLowerCase() ?? ""
  return EXTENSION_KINDS[extension] ?? "file"
}

/** A YouTube time (`90`, `90s`, `1m30s`, `1h2m3s`) in seconds, or 0. */
export const youtubeSeconds = (value: string | null): number => {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value ?? "")
  if (!match) return 0
  const [, hours = 0, minutes = 0, seconds = 0] = match
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
}

/** YouTube's privacy-enhanced player address for a YouTube link: the
 *  video (or playlist) with the player's own controls, starting where the
 *  link's `t=` (shared links) or `start=` says. */
export const youtubePlayerSrc = (src: string): string | null => {
  if (!YOUTUBE_URL.test(src)) return null
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return null
  }
  const id = url.hostname.endsWith("youtu.be")
    ? url.pathname.slice(1)
    : (url.searchParams.get("v") ??
      /\/(?:embed|shorts|live|v)\/([\w-]+)/.exec(url.pathname)?.[1])
  const list = url.searchParams.get("list")
  if (!id && !list) return null
  const player = new URL(
    `https://www.youtube-nocookie.com/embed/${id || "videoseries"}`
  )
  if (list) player.searchParams.set("list", list)
  const start = youtubeSeconds(
    url.searchParams.get("t") ?? url.searchParams.get("start")
  )
  if (start) player.searchParams.set("start", String(start))
  return player.href
}

/** The widths an embed snaps to (the width menu and the resize handles):
 *  steps that tile a row exactly, two halves or three thirds. */
export const EMBED_WIDTHS = ["25%", "33%", "50%", "75%", "100%"]

/** null = no alignment: the embed sits at the start, like unaligned text. */
export const normalizeEmbedAlign = (value: unknown): EmbedAlign | null =>
  value === "left" || value === "right" || value === "center" ? value : null

export const normalizeEmbedWidth = (value: unknown): string =>
  typeof value === "string" && value.trim() ? value.trim() : "100%"

/** The width as a fraction of the column (for side-by-side rows), or 1. */
export const embedWidthFraction = (width: unknown): number => {
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(normalizeEmbedWidth(width))
  return percent ? Number(percent[1]) / 100 : 1
}

// A structural type: the functions build has no DOM types.
type Element = { getAttribute: (name: string) => string | null }

/** Outside the editor (copied HTML, exports) each kind is the tag it's
 *  read with. */
const kindHTML = (
  src: string,
  label: string,
  kind: EmbedKind
): DOMOutputSpec => {
  switch (kind) {
    case "image":
      return ["img", { src, alt: label }]
    case "youtube":
      return ["iframe", { src: youtubePlayerSrc(src) ?? src, title: label }]
    case "pdf":
      return ["iframe", { src, title: label }]
    case "video":
      return ["video", { src, controls: "true", "aria-label": label }]
    case "audio":
      return ["audio", { src, controls: "true", "aria-label": label }]
    case "file":
      return ["a", { href: src }, label]
  }
}

export const Embed = Node.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (element: Element) =>
          safeEmbedSrc(element.getAttribute("data-src")),
        renderHTML: () => ({}),
      },
      // What it shows, for people who can't see it.
      alt: {
        default: null,
        parseHTML: (element: Element) => element.getAttribute("data-alt"),
        renderHTML: () => ({}),
      },
      name: {
        default: null,
        parseHTML: (element: Element) => element.getAttribute("data-name"),
        renderHTML: () => ({}),
      },
      type: {
        default: null,
        parseHTML: (element: Element) => element.getAttribute("data-mime"),
        renderHTML: () => ({}),
      },
      align: {
        default: null,
        parseHTML: (element: Element) =>
          normalizeEmbedAlign(element.getAttribute("data-align")),
        renderHTML: ({ align }) =>
          normalizeEmbedAlign(align) ? { "data-align": align } : {},
      },
      width: {
        default: "100%",
        parseHTML: (element: Element) =>
          normalizeEmbedWidth(element.getAttribute("data-width")),
        renderHTML: ({ width }) => ({
          "data-width": normalizeEmbedWidth(width),
        }),
      },
    }
  },

  parseHTML() {
    return [
      { tag: 'div[data-type="embed"]' },
      // Media pasted from elsewhere becomes an embed.
      ...["img", "video", "audio"].map((tag) => ({
        tag: `${tag}[src]`,
        getAttrs: (element: Element) => {
          const src = safeEmbedSrc(element.getAttribute("src"))
          return src ? { src, alt: element.getAttribute("alt") } : false
        },
      })),
    ]
  },

  renderHTML({ node, HTMLAttributes }) {
    const src = safeEmbedSrc(node.attrs.src) ?? ""
    const name = node.attrs.name || embedFileName(src)
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "embed",
        "data-src": src,
        "data-alt": node.attrs.alt,
        "data-name": node.attrs.name,
        "data-mime": node.attrs.type,
      }),
      kindHTML(src, node.attrs.alt || name, embedKind(src, node.attrs.type)),
    ]
  },

  // A pasted YouTube link embeds the video.
  addPasteRules() {
    return [
      nodePasteRule({
        find: new RegExp(YOUTUBE_URL.source, "g"),
        type: this.type,
        getAttributes: (match) => ({ src: match.input }),
      }),
    ]
  },

  ...createAtomBlockMarkdownSpec({
    nodeName: "embed",
    requiredAttributes: ["src"],
    allowedAttributes: ["src", "alt", "name", "type", "align", "width"],
    // Only what differs from the defaults is written. ponytail: a `"` or
    // `}` in alt text or a name would end the attribute block, so they're
    // written as `'` and `)`; escape them if that ever loses meaning.
    serializeAttributes: (attrs) =>
      Object.entries(attrs)
        .filter(
          ([key, value]) =>
            value != null && !(key === "width" && value === "100%")
        )
        .map(
          ([key, value]) =>
            `${key}="${String(value).replace(/"/g, "'").replace(/\}/g, ")")}"`
        )
        .join(" "),
    // An unsafe address parses to no `src`, so the block isn't created.
    parseAttributes: (attrs) => {
      const { src, ...rest } = parseAttributes(attrs)
      const safe = safeEmbedSrc(src)
      return safe ? { ...rest, src: safe } : rest
    },
  }),
})

/** Reads a markdown image, `![alt](url)`, as an embed: agents and pasted
 *  markdown write images that way. */
export const EmbedMarkdownImage = Extension.create({
  name: "embedMarkdownImage",
  markdownTokenName: "image",
  parseMarkdown: (token, helpers) => {
    const src = safeEmbedSrc(token.href)
    return src
      ? helpers.createNode("embed", { src, alt: token.text || null }, [])
      : []
  },
})

type JSONNode = {
  type?: string
  content?: JSONNode[]
  text?: string
  [key: string]: unknown
}

/** A markdown image mid-sentence parses as an embed inside a paragraph,
 *  which the schema refuses; split such paragraphs around their embeds
 *  (text before, the embed, text after), at any depth. */
export const liftEmbeds = <T extends JSONNode>(node: T): T => {
  if (!node.content) return node
  const content: JSONNode[] = []
  for (const child of node.content.map(liftEmbeds)) {
    // An image alone on its line replaces its paragraph; one with an unsafe
    // address leaves its alt text there, which goes back in a paragraph.
    if (node.type === "doc" && child.type === "text") {
      content.push({ type: "paragraph", content: [child] })
      continue
    }
    if (
      child.type !== "paragraph" ||
      !child.content?.some((inline) => inline.type === "embed")
    ) {
      content.push(child)
      continue
    }
    let run: JSONNode[] = []
    // The text either side of an embed, without the spaces that sat
    // against it.
    const flush = () => {
      const first = run[0]
      const last = run.at(-1)
      if (first?.type === "text")
        run[0] = { ...first, text: first.text?.trimStart() }
      if (last?.type === "text")
        run[run.length - 1] = {
          ...run.at(-1),
          text: run.at(-1)?.text?.trimEnd(),
        }
      run = run.filter((inline) => inline.type !== "text" || inline.text)
      if (run.length) content.push({ ...child, content: run })
      run = []
    }
    for (const inline of child.content) {
      if (inline.type === "embed") {
        flush()
        content.push(inline)
      } else {
        run.push(inline)
      }
    }
    flush()
  }
  return { ...node, content }
}
