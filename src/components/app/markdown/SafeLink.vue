<script lang="ts" setup>
/**
 * SafeLink — custom `link` renderer for every markstream surface.
 * Routes internal URLs through `<RouterLink>` (no full page reload, no
 * loss of in-flight state) and forces external URLs into a new tab
 * with `rel="noopener noreferrer"` so the destination can't navigate
 * the opener window.
 *
 * Links resolve to one of three render modes against
 * `window.location.origin`:
 *   • router   — same-origin app paths (`/foo`, same-origin absolute,
 *                bare relative) → `<RouterLink>`.
 *   • external — cross-origin http(s) (incl. protocol-relative `//host`)
 *                → new tab with `rel="noopener noreferrer"`.
 *   • plain    — in-page anchors (`#section`), `mailto:`/`tel:`, or
 *                empty → native `<a>` with no `target`.
 *   • text     — every other scheme (`javascript:`, `data:`, `file:`, …)
 *                or an unparseable href → rendered as text, no link. This is what makes `#section`
 *                actually scroll (a `<RouterLink to="#section">` would
 *                treat the hash as a route and not scroll) and lets
 *                `mailto:`/`tel:` open the OS handler without a blank tab.
 *
 * Important for chat: the model can write any URL it wants and a
 * default `<a href="...">` opens in the same tab, replacing the app.
 * SafeLink turns that into a contained UX.
 */
import { IconArrowUpRight } from "@/data/icons"
import type { LinkNodeProps } from "markstream-vue"

const props = defineProps<LinkNodeProps>()

const href = computed(() => props.node.href ?? "")

// Schemes a plain <a> may carry. Anything else (javascript:, data:,
// vbscript:, file:, …) renders as text — raw-HTML anchors in chat reach
// here with their href unsanitized, so this is the only scheme gate.
const PLAIN_SCHEMES = new Set(["mailto:", "tel:"])

const linkMode = computed<"router" | "external" | "plain" | "text">(() => {
  const h = href.value
  // In-page anchors and empty hrefs: native <a> so the browser does its
  // built-in scroll-to-id (RouterLink would treat "#x" as a route).
  if (!h || h.startsWith("#")) return "plain"
  // Root-relative app paths route through the SPA — but not protocol-
  // relative "//host" URLs, which are cross-origin.
  if (h.startsWith("/") && !h.startsWith("//")) return "router"
  try {
    // URL parsing normalizes case, whitespace and control chars the same
    // way the browser does, so " JaVa\tScRiPt:" is caught as javascript:.
    const url = new URL(h, window.location.origin)
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.origin === window.location.origin ? "router" : "external"
    }
    return PLAIN_SCHEMES.has(url.protocol) ? "plain" : "text"
  } catch {
    return "text"
  }
})

const title = computed(() => props.node.title || props.node.href)

// Inline citation: an external link whose whole text is a small number, the
// `[n](url "title")` markers web search grounds its answers with. Rendered
// as a superscript numeral; the tooltip names the source.
const isCitation = computed(
  () => linkMode.value === "external" && /^\d{1,2}$/.test(props.node.text ?? "")
)
</script>

<template>
  <!-- Own provider: links also render on surfaces outside the app layout
       (the public changelog page), where no TooltipProvider exists. -->
  <TooltipProvider v-if="isCitation">
    <Tooltip>
      <TooltipTrigger as-child>
        <a
          :href="href"
          :aria-label="node.title || node.href"
          target="_blank"
          rel="noopener noreferrer"
          class="text-muted-foreground hover:text-foreground ml-[0.3em] align-super text-[0.7em] leading-none font-medium tabular-nums transition-colors"
        >
          <!-- An element child opts out of the global external-link ↗. -->
          <span>{{ node.text }}</span>
        </a>
      </TooltipTrigger>
      <TooltipContent class="flex max-w-64 items-center gap-1">
        <span class="truncate">{{ node.title || node.href }}</span>
        <IconArrowUpRight class="size-3 shrink-0" />
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
  <span v-else-if="linkMode === 'text'" :title="title" class="break-all">
    <slot>{{ node.text }}</slot>
  </span>
  <!-- Every real link previews where it goes: the full URL, plus the
       markdown title when the author gave one. -->
  <TooltipProvider v-else>
    <Tooltip :disabled="!href">
      <TooltipTrigger as-child>
        <RouterLink
          v-if="linkMode === 'router'"
          :to="href"
          class="safe-link break-all hover:underline"
        >
          <slot>{{ node.text }}</slot>
        </RouterLink>
        <a
          v-else-if="linkMode === 'external'"
          :href="href"
          target="_blank"
          rel="noopener noreferrer"
          class="safe-link break-all hover:underline"
        >
          <slot>{{ node.text }}</slot>
        </a>
        <a v-else :href="href" class="safe-link break-all hover:underline">
          <slot>{{ node.text }}</slot>
        </a>
      </TooltipTrigger>
      <TooltipContent
        class="flex max-w-80 flex-col items-start gap-0.5 text-left"
      >
        <span v-if="node.title" class="font-medium">{{ node.title }}</span>
        <span class="break-all">{{ href }}</span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>

<style scoped>
/* Links wear the primary colour at full strength. `--primary` itself is a
   fill shade (teal-300 in light, teal-700 in dark): the same hue and chroma
   are kept and only the lightness is set so it reads as text, on the page
   and inside the user bubble (>=4.5:1 checked across accents, both themes).
   `!important` beats markstream's own `.link-node` colour. */
.safe-link {
  color: oklch(from var(--primary) 0.47 c h) !important;
}
:root[data-theme="dark"] .safe-link {
  color: oklch(from var(--primary) 0.8 c h) !important;
}
</style>
