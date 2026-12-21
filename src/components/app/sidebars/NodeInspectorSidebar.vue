<script lang="ts" setup>
import type {
  DocumentStats,
  WorkspaceNode,
  WorkspaceNodeScope,
} from "@/types/nodes"

defineProps<{
  teamId: string | null
  workspaceId: string | null
  scope: WorkspaceNodeScope
  node: WorkspaceNode | null
  /** Live counts from the page's text editor; absent on pages without one. */
  stats?: DocumentStats | null
}>()

const { t } = useI18n()
</script>

<template>
  <Sidebar collapsible="none" class="w-full">
    <Tabs default-value="bot" class="min-h-0 min-w-0 grow">
      <!-- The scroller wraps the list: 3px padding (the focus ring's width)
           keeps the outset ring inside the scroll box, so it isn't clipped;
           the margin gives those 3px back. -->
      <div
        class="no-scrollbar scroll-fade-x m-[calc(var(--spacing)*2-3px)] shrink-0 overflow-x-auto p-[3px]"
      >
        <TabsList
          class="bg-input/50 h-control! w-max min-w-full justify-start p-0"
        >
          <TabsTrigger
            value="bot"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("ai.bot") }}
          </TabsTrigger>
          <TabsTrigger
            value="attachments"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.attachments") }}
          </TabsTrigger>
          <TabsTrigger
            value="related"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.related") }}
          </TabsTrigger>
          <TabsTrigger
            value="details"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.details") }}
          </TabsTrigger>
          <TabsTrigger
            value="activity"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.activity") }}
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="details" class="size-full h-0 min-h-0 min-w-0 grow">
        <NodeDetails
          v-if="teamId && workspaceId && node"
          :team-id="teamId"
          :workspace-id="workspaceId"
          :scope="scope"
          :node="node"
          :stats="stats"
        />
        <div v-else class="text-muted-foreground px-2 text-xs">
          {{ t("inspector.details.empty") }}
        </div>
      </TabsContent>

      <TabsContent
        value="attachments"
        class="size-full h-0 min-h-0 min-w-0 grow"
      >
        <NodeAttachments
          v-if="teamId && workspaceId && node"
          :team-id="teamId"
          :workspace-id="workspaceId"
          :scope="scope"
          :node="node"
        />
        <div v-else class="text-muted-foreground px-2 text-xs">
          {{ t("inspector.attachments.empty") }}
        </div>
      </TabsContent>

      <TabsContent value="related" class="size-full h-0 min-h-0 min-w-0 grow">
        <NodeRelated
          v-if="teamId && workspaceId && node"
          :team-id="teamId"
          :workspace-id="workspaceId"
          :scope="scope"
          :node="node"
        />
        <div v-else class="text-muted-foreground px-2 text-xs">
          {{ t("inspector.related.empty") }}
        </div>
      </TabsContent>

      <TabsContent value="activity" class="size-full h-0 min-h-0 min-w-0 grow">
        <NodeActivityLog
          v-if="teamId && workspaceId && node"
          :team-id="teamId"
          :workspace-id="workspaceId"
          :document-id="node.id"
        />
        <div v-else class="text-muted-foreground px-2 text-xs">
          {{ t("inspector.activity.empty") }}
        </div>
      </TabsContent>

      <TabsContent value="bot" class="size-full h-0 min-h-0 min-w-0 grow">
        <NodeBot
          v-if="teamId && workspaceId && node"
          :team-id="teamId"
          :workspace-id="workspaceId"
          :scope="scope"
          :node="node"
        />
        <div v-else class="text-muted-foreground px-2 text-xs">
          {{ t("ai.botEmpty") }}
        </div>
      </TabsContent>
    </Tabs>
  </Sidebar>
</template>
