<script lang="ts" setup>
import {
  IconArrowLeft,
  IconArrowRight,
  IconHome,
  IconRefreshCcw,
} from "@/data/icons"
import { useRouteBreadcrumbs } from "@/helpers/breadcrumber"

const { t } = useI18n()
const breadcrumbs = useRouteBreadcrumbs()
const router = useRouter()

// Pages teleport custom toggle buttons into these docks. When a dock is
// empty, we render a generic <SubNavigationSidebarToggle/> as a fallback.
// Tracking emptiness via MutationObserver keeps the fallback in sync as
// pages mount/unmount their teleported content.
const leftActionDock = ref<HTMLElement | null>(null)
const rightActionDock = ref<HTMLElement | null>(null)
const leftActionEmpty = ref(true)
const rightActionEmpty = ref(true)

const refreshLeftEmpty = () => {
  leftActionEmpty.value = !leftActionDock.value?.firstElementChild
}
const refreshRightEmpty = () => {
  rightActionEmpty.value = !rightActionDock.value?.firstElementChild
}

useMutationObserver(leftActionDock, refreshLeftEmpty, { childList: true })
useMutationObserver(rightActionDock, refreshRightEmpty, { childList: true })

onMounted(() => {
  void nextTick(() => {
    refreshLeftEmpty()
    refreshRightEmpty()
  })
})
</script>

<template>
  <div class="flex shrink-0 items-center gap-2 overflow-clip p-2">
    <div class="flex items-center gap-2">
      <TooltipProvider>
        <ButtonGroup>
          <SubNavigationSidebarToggle v-if="leftActionEmpty" side="left" />
          <div id="sub-nav-left-action" ref="leftActionDock" class="contents" />
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                :aria-label="t('components.subNavigation.tooltips.home')"
                variant="outline"
                size="icon"
                as-child
              >
                <RouterLink to="/home">
                  <IconHome />
                </RouterLink>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {{ t("components.subNavigation.tooltips.home") }}
            </TooltipContent>
          </Tooltip>
        </ButtonGroup>
      </TooltipProvider>
    </div>
    <ContextMenu>
      <ContextMenuTrigger as-child>
        <!-- One line: the current page truncates first, ancestors cap at
             max-w-48, and the shadcn list's wrap is overridden. -->
        <Breadcrumb class="min-w-0">
          <BreadcrumbList class="flex-nowrap break-normal">
            <BreadcrumbSeparator class="text-muted-foreground/50" />
            <template v-for="item in breadcrumbs" :key="String(item.route)">
              <BreadcrumbItem
                :class="
                  item.isCurrent ? 'min-w-0' : 'max-w-48 min-w-0 shrink-0'
                "
              >
                <BreadcrumbPage
                  v-if="item.isCurrent"
                  class="truncate"
                  :title="String(item.breadcrumb)"
                >
                  {{ item.breadcrumb }}
                </BreadcrumbPage>
                <template v-else>
                  <BreadcrumbPage as-child class="truncate">
                    <BreadcrumbLink as-child>
                      <RouterLink :to="item.route">
                        {{ item.breadcrumb }}
                      </RouterLink>
                    </BreadcrumbLink>
                  </BreadcrumbPage>
                  <BreadcrumbSeparator class="text-muted-foreground/50" />
                </template>
              </BreadcrumbItem>
            </template>
          </BreadcrumbList>
        </Breadcrumb>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem @click="router.go(0)">
          <IconRefreshCcw /> Refresh
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem @click="router.go(-1)">
          <IconArrowLeft /> Go back
        </ContextMenuItem>
        <ContextMenuItem @click="router.go(1)">
          <IconArrowRight /> Go forward
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
    <div class="ms-auto flex items-center gap-2">
      <div
        id="cta-dock"
        class="flex shrink-0 items-center justify-end gap-2 empty:hidden"
      />
      <div id="sub-nav-right-action" ref="rightActionDock" class="contents" />
      <SubNavigationSidebarToggle v-if="rightActionEmpty" side="right" />
    </div>
  </div>
</template>
