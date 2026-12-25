<script lang="ts" setup>
import { state } from "@/modules/theme"

const { t } = useI18n()
</script>

<template>
  <Dialog>
    <DialogTrigger as-child>
      <!-- Only shown where the margin beside the content can hold it. -->
      <button
        type="button"
        class="rounded-control fixed right-4 bottom-4 z-30 hidden flex-col items-center gap-2 min-[1440px]:flex"
      >
        <span class="text-muted-foreground text-xs">
          {{ t("components.landing.qrCode.scan") }}
        </span>
        <span
          class="bg-background/50 group hover:bg-background/75 rounded-control block cursor-pointer overflow-clip border p-2 backdrop-blur-2xl transition"
        >
          <img
            :src="`/assets/images/qr-code-${state}.svg`"
            :alt="t('components.landing.qrCode.alt')"
            class="size-28 opacity-50 transition group-hover:opacity-100"
          />
        </span>
      </button>
    </DialogTrigger>
    <DialogContent class="sm:max-w-sm">
      <DialogHeader class="items-center">
        <DialogTitle>{{ t("components.landing.qrCode.title") }}</DialogTitle>
        <DialogDescription>
          {{ t("components.landing.qrCode.description") }}
        </DialogDescription>
      </DialogHeader>
      <div class="flex items-center justify-center">
        <img
          :src="`/assets/images/qr-code-${state}.svg`"
          :alt="t('components.landing.qrCode.alt')"
        />
      </div>
    </DialogContent>
  </Dialog>
</template>
