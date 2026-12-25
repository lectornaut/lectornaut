<script lang="ts" setup>
import { usePlanFeatures } from "@/composables/usePlanFeatures"
import { usePlanPrices } from "@/composables/usePlanPrices"
import { IconCheck } from "@/data/icons"

definePage({
  meta: {
    description:
      "Create AI agents that read, write, and act for you and your team.",
    layout: "landing",
  },
})

const { t } = useI18n()
const { getPlanPrice, isLoading } = usePlanPrices()
const { tokenLine, workspacesLine, auditLogsLine } = usePlanFeatures()

const planFeatures = computed(() => ({
  personal: [
    tokenLine("personal"),
    workspacesLine("personal"),
    auditLogsLine("personal"),
    t("pages.pricing.features.agentsToolsWorkflows"),
  ],
  professional: [
    tokenLine("professional"),
    workspacesLine("professional"),
    auditLogsLine("professional"),
    t("pages.pricing.features.everythingInPersonal"),
  ],
  business: [
    tokenLine("business"),
    workspacesLine("business"),
    auditLogsLine("business"),
    t("pages.pricing.features.everythingInProfessional"),
  ],
  enterprise: [
    tokenLine("enterprise"),
    workspacesLine("enterprise"),
    t("pages.pricing.features.sso"),
    t("pages.pricing.features.everythingInBusiness"),
  ],
}))
</script>

<template>
  <div class="mx-auto my-32 flex max-w-4xl flex-col gap-32">
    <Tabs default-value="you" class="grid w-full">
      <TabsList class="bg-input/50 h-control! mx-auto p-0">
        <TabsTrigger
          value="you"
          class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
        >
          {{ t("pages.home.forYou") }}
        </TabsTrigger>
        <TabsTrigger
          value="team"
          class="data-[state=active]:border-border! data-[state=active]:bg-background h-control"
        >
          {{ t("pages.home.forTeam") }}
        </TabsTrigger>
      </TabsList>
      <HeroText />
      <!-- Both panels stay mounted in one grid cell, so the taller one sets the
           height and switching tabs never shifts the page. -->
      <div class="grid">
        <TabsContent
          value="you"
          force-mount
          class="data-[state=active]:animate-in data-[state=active]:fade-in col-start-1 row-start-1 data-[state=inactive]:invisible"
          tabindex="-1"
        >
          <div class="mx-auto flex max-w-3xl flex-col gap-16 px-8 py-4">
            <Overview />
            <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
              <RouterLink to="/enter" class="group relative flex items-stretch">
                <Alert
                  class="bg-background flex flex-col items-stretch gap-4 p-4 shadow-md transition group-hover:shadow-lg"
                >
                  <AlertTitle class="flex justify-between gap-2">
                    <div class="flex items-center gap-1.5 font-semibold">
                      <span>{{ t("pages.home.personal") }}</span>
                    </div>
                    <Skeleton v-if="isLoading" class="h-5 w-20" />
                    <Badge
                      v-else-if="getPlanPrice('personal', 'month')"
                      variant="secondary"
                    >
                      {{ getPlanPrice("personal", "month") }}
                    </Badge>
                  </AlertTitle>
                  <AlertDescription
                    class="flex grow flex-col justify-between gap-4"
                  >
                    <ul class="flex flex-col gap-2.5">
                      <li
                        v-for="feature in planFeatures.personal"
                        :key="feature"
                        class="flex items-start gap-2"
                      >
                        <IconCheck class="mt-0.5 shrink-0" />
                        <p class="text-muted-foreground leading-normal">
                          {{ feature }}
                        </p>
                      </li>
                    </ul>
                  </AlertDescription>
                </Alert>
              </RouterLink>
              <RouterLink
                to="/enter"
                class="group relative flex items-stretch after:absolute after:-inset-0.5 after:-z-10 after:bg-linear-to-r after:from-lime-500 after:via-amber-500 after:to-pink-500 after:opacity-20 after:blur-2xl"
              >
                <Alert
                  class="bg-background flex flex-col items-stretch gap-4 p-4 shadow-md transition group-hover:shadow-lg"
                >
                  <AlertTitle class="flex justify-between gap-2">
                    <div class="flex items-center gap-1.5 font-semibold">
                      <span>{{ t("pages.home.professional") }}</span>
                    </div>
                    <Skeleton v-if="isLoading" class="h-5 w-20" />
                    <Badge
                      v-else-if="getPlanPrice('professional', 'month')"
                      variant="secondary"
                    >
                      {{ getPlanPrice("professional", "month") }}
                    </Badge>
                  </AlertTitle>
                  <AlertDescription
                    class="flex grow flex-col justify-between gap-4"
                  >
                    <ul class="flex flex-col gap-2.5">
                      <li
                        v-for="feature in planFeatures.professional"
                        :key="feature"
                        class="flex items-start gap-2"
                      >
                        <IconCheck class="mt-0.5 shrink-0" />
                        <p class="text-muted-foreground leading-normal">
                          {{ feature }}
                        </p>
                      </li>
                    </ul>
                  </AlertDescription>
                </Alert>
              </RouterLink>
            </div>
          </div>
        </TabsContent>
        <TabsContent
          value="team"
          force-mount
          class="data-[state=active]:animate-in data-[state=active]:fade-in col-start-1 row-start-1 data-[state=inactive]:invisible"
          tabindex="-1"
        >
          <div class="mx-auto flex max-w-3xl flex-col gap-16 px-8 py-4">
            <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
              <RouterLink
                to="/enter"
                class="group relative flex items-stretch after:absolute after:-inset-0.5 after:-z-10 after:bg-linear-to-r after:from-lime-500 after:via-amber-500 after:to-pink-500 after:opacity-20 after:blur-2xl"
              >
                <Alert
                  class="bg-background flex flex-col items-stretch gap-4 p-4 shadow-md transition group-hover:shadow-lg"
                >
                  <AlertTitle class="flex justify-between gap-2">
                    <div class="flex items-center gap-1.5 font-semibold">
                      <span>{{ t("pages.home.business") }}</span>
                    </div>
                    <Skeleton v-if="isLoading" class="h-5 w-20" />
                    <Badge
                      v-else-if="getPlanPrice('business', 'month')"
                      variant="secondary"
                    >
                      {{ getPlanPrice("business", "month") }}
                    </Badge>
                  </AlertTitle>
                  <AlertDescription
                    class="flex grow flex-col justify-between gap-4"
                  >
                    <ul class="flex flex-col gap-2.5">
                      <li
                        v-for="feature in planFeatures.business"
                        :key="feature"
                        class="flex items-start gap-2"
                      >
                        <IconCheck class="mt-0.5 shrink-0" />
                        <p class="text-muted-foreground leading-normal">
                          {{ feature }}
                        </p>
                      </li>
                    </ul>
                  </AlertDescription>
                </Alert>
              </RouterLink>
              <RouterLink to="/enter" class="group relative flex items-stretch">
                <Alert
                  class="bg-background flex flex-col items-stretch gap-4 p-4 shadow-md transition group-hover:shadow-lg"
                >
                  <AlertTitle class="flex justify-between gap-2">
                    <div class="flex items-center gap-1.5 font-semibold">
                      <span>{{ t("pages.home.enterprise") }}</span>
                    </div>
                    <Skeleton v-if="isLoading" class="h-5 w-20" />
                    <Badge
                      v-else-if="getPlanPrice('enterprise', 'month')"
                      variant="secondary"
                    >
                      {{ getPlanPrice("enterprise", "month") }}
                    </Badge>
                  </AlertTitle>
                  <AlertDescription
                    class="flex grow flex-col justify-between gap-4"
                  >
                    <ul class="flex flex-col gap-2.5">
                      <li
                        v-for="feature in planFeatures.enterprise"
                        :key="feature"
                        class="flex items-start gap-2"
                      >
                        <IconCheck class="mt-0.5 shrink-0" />
                        <p class="text-muted-foreground leading-normal">
                          {{ feature }}
                        </p>
                      </li>
                    </ul>
                  </AlertDescription>
                </Alert>
              </RouterLink>
            </div>
            <Overview />
          </div>
        </TabsContent>
      </div>
    </Tabs>
    <Users />
  </div>
</template>
