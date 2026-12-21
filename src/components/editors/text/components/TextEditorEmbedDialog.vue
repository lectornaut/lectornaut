<script lang="ts" setup>
/**
 * The embed dialog: a URL field (an image, a YouTube link, a PDF, any file)
 * and optional alt text, plus an upload of any file, inserting a new embed
 * or (given `src`) changing the selected one's address and alt text.
 */
import { safeEmbedSrc } from "@lectornaut/shared/embed"

import { IconFile, IconUpload } from "@/data/icons"

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    open: boolean
    /** Uploads a picked file and resolves to a permanent https URL. Upload
     * affordance is hidden when the host provides no uploader. */
    uploadFile?: ((file: File) => Promise<string>) | null
    /** The address being edited; null inserts a new one. */
    src?: string | null
    /** The edited embed's alt text. */
    alt?: string | null
  }>(),
  {
    uploadFile: null,
    src: null,
    alt: null,
  }
)

const emit = defineEmits<{
  (e: "update:open", value: boolean): void
  (
    e: "submit",
    embed: {
      src: string
      alt: string | null
      file?: { name: string; type: string }
    }
  ): void
}>()

const isEditing = computed(() => props.src !== null)
const text = (key: string) => t(`components.textEditor.embedDialog.${key}`)

const url = ref("")
const altInput = ref("")
const altText = () => altInput.value.trim() || null
const error = ref<string | null>(null)
const isUploading = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

// Bumped on every upload and every close, so a dismissed upload is dropped.
let uploadRun = 0

const pickFile = () => {
  fileInput.value?.click()
}

const uploadPickedFile = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ""
  const upload = props.uploadFile
  if (!file || !upload) {
    return
  }

  error.value = null
  const run = ++uploadRun
  isUploading.value = true
  try {
    const src = await upload(file)
    // Dismissed mid-upload: the user cancelled, so never insert late.
    if (run !== uploadRun) return
    emit("submit", {
      src,
      alt: altText(),
      file: { name: file.name, type: file.type },
    })
    closeDialog()
  } catch (uploadError) {
    if (run !== uploadRun) return
    error.value =
      (uploadError as Error).message || t("components.textEditor.uploadFailed")
  } finally {
    if (run === uploadRun) isUploading.value = false
  }
}

const resetState = () => {
  url.value = ""
  altInput.value = ""
  error.value = null
  uploadRun++
  isUploading.value = false
}

const closeDialog = () => {
  emit("update:open", false)
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      url.value = props.src ?? ""
      altInput.value = props.alt ?? ""
    } else {
      resetState()
    }
  }
)

const insertFromUrl = () => {
  const normalized = safeEmbedSrc(url.value)
  if (!normalized) {
    error.value = text("invalidUrl")
    return
  }

  emit("submit", { src: normalized, alt: altText() })
  closeDialog()
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{{
          isEditing ? text("editTitle") : text("title")
        }}</DialogTitle>
        <DialogDescription>{{
          isEditing ? text("editDescription") : text("description")
        }}</DialogDescription>
      </DialogHeader>

      <FieldGroup>
        <Field :data-invalid="!!error || undefined">
          <FieldLabel for="editor-embed-url">{{ text("urlLabel") }}</FieldLabel>
          <Input
            id="editor-embed-url"
            v-model="url"
            :placeholder="text('urlPlaceholder')"
            :aria-invalid="!!error || undefined"
            autofocus
            @input="error = null"
            @keydown.enter.prevent="insertFromUrl"
          />
          <FieldError v-if="error">
            {{ error }}
          </FieldError>
        </Field>
        <Field>
          <FieldLabel for="editor-embed-alt">{{ text("altLabel") }}</FieldLabel>
          <Input
            id="editor-embed-alt"
            v-model="altInput"
            :placeholder="text('altPlaceholder')"
            @keydown.enter.prevent="insertFromUrl"
          />
          <FieldDescription>{{ text("altDescription") }}</FieldDescription>
        </Field>
      </FieldGroup>

      <DialogFooter class="gap-2">
        <template v-if="uploadFile">
          <input
            ref="fileInput"
            type="file"
            class="hidden"
            @change="uploadPickedFile"
          />
          <Button
            variant="outline"
            class="sm:mr-auto"
            :disabled="isUploading"
            @click="pickFile"
          >
            <Spinner v-if="isUploading" />
            <IconUpload v-else />
            {{ text("uploadButton") }}
          </Button>
        </template>
        <DialogClose as-child>
          <Button variant="outline">
            {{ t("actions.cancel") }}
            <Kbd>Esc</Kbd>
          </Button>
        </DialogClose>
        <Button data-dialog-action @click="insertFromUrl">
          <IconFile />
          {{ isEditing ? text("saveButton") : text("insertButton") }}
          <Kbd>↩</Kbd>
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
