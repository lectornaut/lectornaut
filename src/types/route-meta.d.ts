import "vue-router"

declare module "vue-router" {
  interface RouteMeta {
    /**
     * Static page name: the tab label, the breadcrumb, and the document
     * title. Pages whose name is only known at runtime (an open file, a chat,
     * a team) add it on top with `usePageTitle`.
     */
    title?: string
    /** `<meta name="description">` for the page. */
    description?: string
    /** Layout from `src/layouts`; `false` renders the page bare. */
    layout?: string | false
    requiresUser?: boolean
    requiresGuest?: boolean
  }
}
