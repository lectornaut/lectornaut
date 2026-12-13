<script setup lang="ts">
/**
 * What the user picked, shown in the shape they picked it from: the
 * Questionnaire, read-only, holding only the chosen answers, each ticked.
 * Used by an answered `askQuestion` and by a generative-UI action turn.
 *
 * `multiple` swaps the radio dot for the check indicator. Choices are
 * disabled one by one (disabling the item drops it from the flow) and
 * un-dimmed, since this is a record, not an unavailable option.
 */
defineProps<{ title?: string; answers: string[] }>()
</script>

<template>
  <Card>
    <CardContent>
      <Questionnaire @submit.prevent>
        <QuestionnaireItem name="answer" multiple>
          <QuestionnaireTitle v-if="title">{{ title }}</QuestionnaireTitle>
          <QuestionnaireChoices>
            <QuestionnaireChoice
              v-for="(answer, index) in answers"
              :key="index"
              :value="answer"
              checked
              disabled
              class="whitespace-pre-line data-disabled:opacity-100"
            >
              {{ answer }}
            </QuestionnaireChoice>
          </QuestionnaireChoices>
        </QuestionnaireItem>
      </Questionnaire>
    </CardContent>
  </Card>
</template>
