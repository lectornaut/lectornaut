<script lang="ts" setup>
import { IconCircleHelp } from "@/data/icons"

const { t } = useI18n()

const accordionItems = computed(() =>
  (["training", "connections", "models", "cancel"] as const).map((id) => ({
    value: id,
    title: t(`landing.faq.items.${id}.title`),
    content: t(`landing.faq.items.${id}.content`),
  }))
)
</script>

<template>
  <Tooltip>
    <Drawer swipe-direction="right">
      <DrawerTrigger as-child>
        <TooltipTrigger as-child>
          <Button
            :aria-label="t('landing.faq.tooltip')"
            variant="ghost"
            size="icon"
          >
            <IconCircleHelp />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {{ t("landing.faq.tooltip") }}
        </TooltipContent>
      </DrawerTrigger>
      <DrawerContent class="outline-hidden">
        <DrawerHeader class="shrink-0">
          <DrawerTitle> {{ t("landing.faq.title") }} </DrawerTitle>
          <DrawerDescription class="sr-only">
            {{ t("landing.faq.description") }}
          </DrawerDescription>
        </DrawerHeader>
        <ScrollContainer class="scrollbar-gutter-auto! px-4">
          <Accordion type="single" collapsible class="shrink-0">
            <AccordionItem
              v-for="item in accordionItems"
              :key="item.value"
              :value="item.value"
            >
              <AccordionTrigger>
                {{ item.title }}
              </AccordionTrigger>
              <AccordionContent>
                {{ item.content }}
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </ScrollContainer>
        <DrawerFooter class="mb-safe-bottom">
          <Button as-child>
            <RouterLink to="/enter">
              {{ t("landing.header.getStarted") }}
            </RouterLink>
          </Button>
          <DrawerClose as-child>
            <Button variant="outline"> {{ t("actions.close") }} </Button>
          </DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  </Tooltip>
</template>
