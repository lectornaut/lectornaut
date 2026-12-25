<script lang="ts" setup>
import {
  IconLogosDiscord,
  IconLogosGoogle,
  IconLogosLinkedin,
  IconLogosMeta,
  IconLogosMicrosoftWindows,
  IconLogosNetflix,
  IconLogosPinterest,
  IconLogosReddit,
  IconLogosSlack,
  IconLogosSpotify,
  IconLogosTwitter,
  IconLogosZoom,
} from "@/data/icons"

const { t } = useI18n()

const users = [
  {
    icon: IconLogosGoogle,
    name: "Google",
  },
  {
    icon: IconLogosMeta,
    name: "Meta",
  },
  {
    icon: IconLogosMicrosoftWindows,
    name: "Microsoft",
  },
  {
    icon: IconLogosNetflix,
    name: "Netflix",
  },
  {
    icon: IconLogosLinkedin,
    name: "LinkedIn",
  },
  {
    icon: IconLogosPinterest,
    name: "Pinterest",
  },
  {
    icon: IconLogosReddit,
    name: "Reddit",
  },
  {
    icon: IconLogosDiscord,
    name: "Discord",
  },
  {
    icon: IconLogosTwitter,
    name: "Twitter",
  },
  {
    icon: IconLogosSlack,
    name: "Slack",
  },
  {
    icon: IconLogosZoom,
    name: "Zoom",
  },
  {
    icon: IconLogosSpotify,
    name: "Spotify",
  },
]
</script>

<template>
  <div class="mx-8 my-4 grid grid-cols-1">
    <p class="text-muted-foreground mx-auto mb-16 max-w-4xl text-center">
      {{ t("landing.users") }}
    </p>
    <Carousel
      class="w-full mask-x-from-[calc(100%-4rem)]"
      :opts="{
        align: 'start',
        loop: true,
      }"
    >
      <CarouselContent class="-ml-16">
        <CarouselItem
          v-for="(user, index) in users"
          :key="index"
          class="basis-auto pl-16"
        >
          <Component
            :is="user.icon"
            class="h-5 w-auto opacity-50 contrast-0 grayscale-100 invert-100"
          />
        </CarouselItem>
      </CarouselContent>
    </Carousel>
  </div>
</template>
