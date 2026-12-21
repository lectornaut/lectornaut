<script lang="ts" setup>
import { IconYoutube } from "@/data/icons"

const { t } = useI18n()

defineProps<{ open: boolean }>()

const emit = defineEmits<{
  (e: "update:open", value: boolean): void
  /** Resolves `false` when the URL isn't a YouTube video (dialog stays open). */
  (e: "submit", value: string, done: (ok: boolean) => void): void
}>()

const url = ref("")
const invalid = ref(false)

const submit = () => {
  emit("submit", url.value.trim(), (ok) => {
    invalid.value = !ok
    if (ok) {
      url.value = ""
      emit("update:open", false)
    }
  })
}
</script>

<template>
  <Dialog
    :open="open"
    @update:open="
      (value) => {
        invalid = false
        emit('update:open', value)
      }
    "
  >
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{
          t("components.textEditor.videoDialog.title")
        }}</DialogTitle>
        <DialogDescription>
          {{ t("components.textEditor.videoDialog.description") }}
        </DialogDescription>
      </DialogHeader>
      <Field :data-invalid="invalid || undefined">
        <FieldLabel for="editor-video-input">{{
          t("components.textEditor.videoDialog.urlLabel")
        }}</FieldLabel>
        <Input
          id="editor-video-input"
          v-model="url"
          :aria-invalid="invalid || undefined"
          placeholder="https://www.youtube.com/watch?v=..."
          autofocus
          @input="invalid = false"
          @keydown.enter.prevent="submit"
        />
        <FieldError v-if="invalid">
          {{ t("components.textEditor.videoDialog.invalid") }}
        </FieldError>
      </Field>
      <DialogFooter class="gap-2">
        <DialogClose as-child>
          <Button variant="outline">
            {{ t("actions.cancel") }}
            <Kbd>Esc</Kbd>
          </Button>
        </DialogClose>
        <Button data-dialog-action :disabled="!url.trim()" @click="submit">
          <IconYoutube />
          {{ t("components.textEditor.videoDialog.insert") }}
          <Kbd>↩</Kbd>
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
