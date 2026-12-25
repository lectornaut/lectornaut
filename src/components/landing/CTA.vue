<script lang="ts" setup>
import { useHotkey } from "@tanstack/vue-hotkeys"
import { useCurrentUser, useIsCurrentUserLoaded } from "vuefire"

const { t } = useI18n()
const router = useRouter()
const user = useCurrentUser()
const isUserLoaded = useIsCurrentUserLoaded()

useHotkey("Enter", () => {
  if (user.value) {
    router.push("/start")
  } else {
    router.push("/enter")
  }
})
</script>

<template>
  <div
    class="before:from-background pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center p-4 before:absolute before:inset-0 before:bg-linear-to-t before:backdrop-blur-2xl before:[mask:linear-gradient(transparent,black_95%)]"
  >
    <div
      class="bg-background/5 mb-safe-bottom pointer-events-auto flex items-center gap-1.5 rounded-full border p-1.5 shadow-xl backdrop-blur-2xl"
    >
      <TooltipProvider>
        <Tooltip>
          <Button v-if="!isUserLoaded" variant="ghost" size="icon" disabled>
            <Spinner />
          </Button>
          <TooltipTrigger v-else-if="user" as-child>
            <Button as-child variant="outline">
              <RouterLink to="/start">
                {{ t("landing.header.openApp") }}
              </RouterLink>
            </Button>
          </TooltipTrigger>
          <EnterTrigger v-else>
            <TooltipTrigger as-child>
              <Button variant="outline">
                {{ t("landing.header.getStarted") }}
              </Button>
            </TooltipTrigger>
          </EnterTrigger>
          <TooltipContent>
            <i18n-t
              :keypath="user ? 'landing.cta.openHint' : 'landing.cta.enterHint'"
              tag="span"
            >
              <template #key><Kbd>↩</Kbd></template>
            </i18n-t>
          </TooltipContent>
        </Tooltip>
        <Faq />
      </TooltipProvider>
    </div>
  </div>
</template>
