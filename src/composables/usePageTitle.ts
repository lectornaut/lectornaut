/**
 * Page titles — one source for the document title, the tab label and the
 * breadcrumb.
 *
 * - Static name: `definePage({ meta: { title, description } })`.
 * - Runtime name (open file, chat, team, public profile): the page calls
 *   {@link usePageTitle} with a getter. It's keyed to the route path, so it
 *   never leaks into the next page.
 *
 * Consumers read {@link usePageTitles}: App.vue (document head),
 * `useTabRouterSync` (tab label) and the breadcrumb bar.
 */
import {
  computed,
  effectScope,
  onScopeDispose,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "vue"
import { useRoute } from "vue-router"

const APP_NAME = "Lectornaut"
const APP_DESCRIPTION = "The core platform for building AI agents"

const liveTitle = shallowRef<{ path: string; title: string } | null>(null)

export interface PageTitles {
  /** `meta.title` of the current route. */
  section: string | undefined
  /** Runtime title supplied by the page, if any. */
  live: string | undefined
  /** Tab label / current breadcrumb: live title, else the static one. */
  label: string
  /** `<title>` text (before the " | Lectornaut" template). */
  document: string | undefined
  description: string
}

let titles: ComputedRef<PageTitles> | undefined

/** App-wide resolved titles for the current route (one shared computed). */
export function usePageTitles(): ComputedRef<PageTitles> {
  if (titles) return titles
  // `useRoute()` is the global reactive current route, so one detached
  // computed serves every caller and outlives whichever component asked first.
  const route = useRoute()
  titles = effectScope(true).run(() =>
    computed<PageTitles>(() => {
      const section = route.meta.title
      const live =
        liveTitle.value?.path === route.path ? liveTitle.value.title : undefined
      return {
        section,
        live,
        label: live || section || APP_NAME,
        document:
          live && section && live !== section
            ? `${live} · ${section}`
            : live || section,
        description: route.meta.description || APP_DESCRIPTION,
      }
    })
  )!
  return titles
}

/** Document `<title>` template: "Page | Lectornaut", or just "Lectornaut". */
export const titleTemplate = (title?: string | null) =>
  title ? `${title} | ${APP_NAME}` : APP_NAME

/**
 * Supply the current page's runtime title. Empty values fall back to the
 * route's static `meta.title`.
 */
export function usePageTitle(
  title: MaybeRefOrGetter<string | null | undefined>
) {
  const route = useRoute()
  // While this page unmounts the route has already moved on; don't stamp
  // this title onto the next page's path.
  const ownRouteName = route.name

  watch(
    [() => toValue(title)?.trim(), () => route.path],
    ([value, path]) => {
      if (route.name !== ownRouteName) return
      if (value) {
        if (liveTitle.value?.path !== path || liveTitle.value.title !== value)
          liveTitle.value = { path, title: value }
      } else if (liveTitle.value?.path === path) {
        liveTitle.value = null
      }
    },
    { immediate: true }
  )

  onScopeDispose(() => {
    if (liveTitle.value?.path === route.path) liveTitle.value = null
  })
}
