import { usePageTitles } from "@/composables/usePageTitle"
import type { RouteLocationRaw } from "vue-router"

export interface BreadcrumbItem {
  breadcrumb: string
  route: RouteLocationRaw
  isCurrent: boolean
}

/**
 * Breadcrumb trail for the current route: at most two crumbs.
 *
 * - Section: the first path segment's page (`/teams`, `/bot`, `/write`), as a
 *   link when the current page is below it.
 * - Current page: its runtime title (`usePageTitle`) or static `meta.title`.
 *
 * Routes are at most one level deep, so one `router.resolve` covers it.
 */
export const useRouteBreadcrumbs = () => {
  const router = useRouter()
  const route = useRoute()
  const titles = usePageTitles()

  return computed<BreadcrumbItem[]>(() => {
    const sectionPath = `/${route.path.split("/").filter(Boolean)[0] ?? ""}`
    const atSection = route.path === sectionPath
    const sectionTitle = atSection
      ? route.meta.title
      : router.resolve(sectionPath).meta.title
    const { live } = titles.value

    const items: BreadcrumbItem[] = []
    if (sectionTitle && (!atSection || live)) {
      items.push({
        breadcrumb: sectionTitle,
        route: sectionPath,
        isCurrent: false,
      })
    }
    // Below the section on the same page component (`/bot/:id`), the static
    // title would just repeat the section, so wait for the runtime one.
    const current =
      live ||
      (atSection || route.meta.title !== sectionTitle
        ? route.meta.title
        : undefined)
    if (current) {
      items.push({ breadcrumb: current, route: route.path, isCurrent: true })
    } else if (items.length) {
      items[items.length - 1].isCurrent = true
    }
    return items
  })
}
