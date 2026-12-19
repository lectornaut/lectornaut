<script lang="ts" setup>
const { t } = useI18n()
</script>

<template>
  <Sidebar collapsible="none" class="w-full">
    <Tabs default-value="details" class="min-h-0 min-w-0 grow">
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
            value="details"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.details") }}
          </TabsTrigger>
          <TabsTrigger
            value="actions"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.actions") }}
          </TabsTrigger>
          <TabsTrigger
            value="attachments"
            class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
          >
            {{ t("inspector.tabs.attachments") }}
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="details" class="size-full h-0 min-h-0 min-w-0 grow">
        <BotChatDetails />
      </TabsContent>

      <TabsContent value="actions" class="size-full h-0 min-h-0 min-w-0 grow">
        <BotChatActions />
      </TabsContent>

      <TabsContent
        value="attachments"
        class="size-full h-0 min-h-0 min-w-0 grow"
      >
        <SessionAttachments />
      </TabsContent>
    </Tabs>
  </Sidebar>
</template>
