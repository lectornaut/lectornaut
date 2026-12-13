<script lang="ts" setup>
import { useTeamActions } from "@/composables/useTeamActions"
import { IconArrowRight, IconCreditCard, IconSparkles } from "@/data/icons"
import { isUserMembership } from "@/types/membership"

const emit = defineEmits<{
  skip: []
}>()

const { t } = useI18n()

// Owners/admins hold MANAGE_BILLING; everyone else is pointed at them.
const { canManageBilling, teamMembers } = useTeamActions()

const billingContacts = computed(() =>
  teamMembers.value
    .filter(isUserMembership)
    .filter((m) => m.role === "owner" || m.role === "admin")
    .sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner"))
)
</script>

<template>
  <!-- Mirrors TeamSelector / WorkspaceSelector: card holds the action, escape sits below. -->
  <Empty>
    <EmptyHeader>
      <EmptyMedia variant="icon">
        <IconCreditCard />
      </EmptyMedia>
      <EmptyTitle>{{ t("components.teamPlanSelector.title") }}</EmptyTitle>
      <EmptyDescription>
        {{
          canManageBilling
            ? t("components.teamPlanSelector.description")
            : t("components.teamPlanSelector.memberDescription")
        }}
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent
      class="bg-background rounded-surface flex max-w-xs flex-col items-stretch gap-2 border p-2"
    >
      <Button
        v-if="canManageBilling"
        variant="secondary"
        class="justify-start"
        as-child
      >
        <RouterLink to="/welcome?step=5">
          <IconSparkles />
          {{ t("components.teamPlanSelector.choosePlan") }}
        </RouterLink>
      </Button>
      <template v-else>
        <Button
          v-for="contact in billingContacts"
          :key="contact.userId"
          variant="ghost"
          class="justify-start"
          :as="contact.user?.email ? 'a' : 'div'"
          :href="
            contact.user?.email ? `mailto:${contact.user.email}` : undefined
          "
          :title="contact.user?.email"
        >
          <AppAvatar
            class="size-4"
            :src="contact.user?.photoURL"
            :name="contact.user?.displayName || contact.user?.email"
          />
          <span class="truncate">
            {{ contact.user?.displayName || contact.user?.email }}
          </span>
          <span class="text-muted-foreground ms-auto">
            {{ t(`settings.members.roles.${contact.role}`) }}
          </span>
        </Button>
      </template>
    </EmptyContent>
    <Button variant="outline" @click="emit('skip')">
      <IconArrowRight />
      {{
        canManageBilling
          ? t("components.teamPlanSelector.skipForNow")
          : t("components.teamPlanSelector.continueForNow")
      }}
    </Button>
  </Empty>
</template>
