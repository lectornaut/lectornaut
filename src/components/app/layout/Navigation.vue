<script lang="ts" setup>
import { useNavigation } from "@/composables/useNavigation"
import { isTauri, useIsFullscreen } from "@/composables/usePlatform"
import { IconBadgeCheck, IconGripHorizontal, IconRotateCcw } from "@/data/icons"
import { useSidebarAppearance } from "@/composables/useSidebarAppearance"
import { RAIL_LABEL_BUTTON_CLASS } from "@/helpers/sidebarRail"

const { t } = useI18n()
const isFullscreen = useIsFullscreen()
// The labelled rail already shows the name, so the rail tooltip repeats it.
// `labelsLeaving` (MainSidebar's collapse fade) keeps it off until the fade
// ends: toggling the tooltip re-creates the button and would cut the fade.
const props = defineProps<{ labelsLeaving?: boolean }>()
const { view: sidebarView } = useSidebarAppearance()
const railLabels = computed(
  () => sidebarView.value === "labels" || props.labelsLeaving
)

// Drag-reorder targets; the wiring lives in useNavigation. `el` is the live
// sidebar list, `rosterListEl` is the edit dialog's roster list.
const el = ref<HTMLElement>()
const rosterListEl = ref<HTMLElement>()

// Navigation roster + drag-reorder wiring (see useNavigation). The stores stay
// the source of truth; the composable derives the agent roster metadata and
// re-exposes the nav-item state/actions the template binds.
const {
  isLoading,
  activeNavItems,
  toggleNavItem,
  resetNavItems,
  agentsSidebarVisible,
  isAgentVisible,
  setAgentVisible,
  pickerAgents,
  memberAgentIds,
  agentKindIcon,
  agentKindLabel,
  agentAvatarSeed,
  editOpen,
  rosterItems,
  isItemActive,
} = useNavigation(el, rosterListEl)

// The edit sheet has no in-list trigger; MainSidebar's right-click context
// menu opens it through this.
defineExpose({ openEdit: () => (editOpen.value = true) })
</script>

<template>
  <SidebarGroup
    class="[[data-rail=labels]_&]:group-data-[collapsible=icon]:px-0"
  >
    <SidebarGroupContent
      id="tour-primary-navigation"
      class="group-data-[collapsible=icon]:w-8 [[data-rail=labels]_&]:group-data-[collapsible=icon]:w-full"
    >
      <SidebarMenu ref="el">
        <template v-if="isLoading">
          <SidebarMenuItem v-for="n in 5" :key="n">
            <SidebarMenuSkeleton />
          </SidebarMenuItem>
        </template>
        <template v-else>
          <SidebarMenuItem
            v-for="item in activeNavItems"
            :key="item.id"
            class="group/nav nav-item"
          >
            <!-- Active fill is the shell-edge ink (foreground at low alpha),
                 not opaque sidebar-accent: the window is translucent, and
                 muted sat at the backdrop's own value, so the item vanished.
                 The hover: copy outranks shadcn's later hover:bg-sidebar-accent.
                 Hover and press use the same ink at half strength, a step
                 toward active (opaque muted read as a pasted-on patch). -->
            <SidebarMenuButton
              :class="[
                'group-has-[.router-link-active]/nav:text-sidebar-accent-foreground group-has-[.router-link-active]/nav:bg-(--shell-edge) hover:bg-(--shell-edge)/50 group-has-[.router-link-active]/nav:hover:bg-(--shell-edge) active:bg-(--shell-edge)/50',
                RAIL_LABEL_BUTTON_CLASS,
              ]"
              :tooltip="
                railLabels ? undefined : t('navigation.menu.' + item.id)
              "
              as-child
            >
              <RouterLink :to="item.url">
                <Component :is="item.icon" />
                <span class="truncate">
                  {{ t("navigation.menu." + item.id) }}
                </span>
              </RouterLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </template>
        <Sheet v-model:open="editOpen">
          <SheetContent
            class="rounded-surface m-2 mt-[calc(var(--spacing-titlebar-height,0px)+(--spacing(2)))] h-auto! gap-0 overflow-clip border"
            side="left"
            :class="{ 'mt-12': isTauri && !isFullscreen }"
          >
            <SheetHeader>
              <SheetTitle>{{ t("common.edit") }}</SheetTitle>
              <SheetDescription>
                {{ t("navigation.showMore") }}
              </SheetDescription>
            </SheetHeader>
            <ScrollContainer>
              <div class="flex grow flex-col gap-4 px-6">
                <!--
                Unified, draggable roster: every menu item as an Item row with a
                drag handle (reorder) + Switch (visibility). Reordering this
                list persists the active subset's order; see useNavigation.
              -->
                <FieldSet class="gap-0">
                  <FieldLegend variant="label">
                    {{ t("navigation.groups.navigation") }}
                  </FieldLegend>
                  <ItemGroup ref="rosterListEl" class="gap-2">
                    <Item
                      v-for="item in rosterItems"
                      :key="item.id"
                      variant="outline"
                      size="xs"
                      class="roster-item"
                    >
                      <Button
                        class="nav-drag-handle cursor-grab touch-none active:cursor-grabbing"
                        variant="ghost"
                        size="icon-xs"
                        :aria-label="t('common.reorder')"
                      >
                        <IconGripHorizontal />
                      </Button>
                      <ItemMedia variant="icon">
                        <Component :is="item.icon" />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{{
                          t("navigation.menu." + item.id)
                        }}</ItemTitle>
                      </ItemContent>
                      <ItemActions>
                        <Switch
                          :model-value="isItemActive(item.id)"
                          @update:model-value="toggleNavItem(item.id, $event)"
                        />
                      </ItemActions>
                    </Item>
                  </ItemGroup>
                </FieldSet>

                <!--
                Agents section, flattened from the old submenu. The master
                toggle gates the per-agent rows (mirrors the MainSidebar `v-if`);
                per-agent rows go disabled when it's off.
              -->
                <FieldSet class="gap-0">
                  <FieldLegend variant="label">
                    {{ t("navigation.groups.agents") }}
                  </FieldLegend>
                  <ItemGroup class="gap-2">
                    <Item variant="outline" size="xs">
                      <ItemContent>
                        <ItemTitle>{{
                          t("navigation.agentsSidebar")
                        }}</ItemTitle>
                      </ItemContent>
                      <ItemActions>
                        <Switch v-model="agentsSidebarVisible" />
                      </ItemActions>
                    </Item>
                    <template v-if="pickerAgents.length">
                      <Item
                        v-for="agent in pickerAgents"
                        :key="agent.id"
                        variant="outline"
                        size="xs"
                        :data-disabled="!agentsSidebarVisible || undefined"
                        class="data-disabled:opacity-50"
                      >
                        <ItemMedia variant="image" class="rounded-full">
                          <AppAvatar
                            variant="beam"
                            :name="agentAvatarSeed(agent)"
                            class="size-4"
                          />
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle class="truncate">
                            {{ agent.name }}
                          </ItemTitle>
                        </ItemContent>
                        <ItemActions>
                          <!--
                          Indicator cluster: membership check (badge-check) to
                          the LEFT of the agent-kind glyph (sparkle = custom,
                          sparkles = built-in). Mirrors the Agents sidebar.
                        -->
                          <TooltipProvider>
                            <Tooltip v-if="memberAgentIds.has(agent.id)">
                              <TooltipTrigger as-child>
                                <span><IconBadgeCheck /></span>
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                {{ t("ai.agents.teamMember") }}
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger as-child>
                                <span
                                  ><Component :is="agentKindIcon(agent.id)"
                                /></span>
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                {{ agentKindLabel(agent.id) }}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <Switch
                            :model-value="isAgentVisible(agent.id)"
                            :disabled="!agentsSidebarVisible"
                            @update:model-value="
                              setAgentVisible(agent.id, $event)
                            "
                          />
                        </ItemActions>
                      </Item>
                    </template>
                    <Empty v-else class="py-6">
                      <EmptyDescription>
                        {{ t("navigation.agentsEmpty") }}
                      </EmptyDescription>
                    </Empty>
                  </ItemGroup>
                </FieldSet>
              </div>
            </ScrollContainer>
            <SheetFooter>
              <Button
                variant="secondary"
                class="justify-start"
                @click="resetNavItems"
              >
                <IconRotateCcw />
                {{ t("common.reset") }}
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </SidebarMenu>
    </SidebarGroupContent>
  </SidebarGroup>
</template>
