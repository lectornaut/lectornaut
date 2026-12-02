import { toast } from "@/helpers/toast"

type ImageValidationResult = { ok: true } | { ok: false; message: string }

function validateImageFile(
  file: File | null | undefined,
  maxSize = 5 * 1024 * 1024
): ImageValidationResult {
  if (!file) return { ok: false, message: "No file provided." }
  if (!file.type || !file.type.startsWith("image/")) {
    return { ok: false, message: "Only image files are allowed." }
  }
  if (file.size > maxSize) {
    return {
      ok: false,
      message: `Image must be less than ${Math.round(maxSize / (1024 * 1024))}MB.`,
    }
  }
  return { ok: true }
}

interface UsePhotoUploadOptions {
  /** Function to call when photo upload succeeds */
  onUpload: (id: string, file: File) => Promise<void>
  /** Function to check if upload is allowed */
  canUpload?: () => boolean
}

/**
 * Composable for handling photo uploads with file validation.
 * Follows Single Responsibility Principle - handles only photo upload flow.
 */
export function usePhotoUpload(options: UsePhotoUploadOptions) {
  const itemIdToUpdate = ref<string | null>(null)
  const isUploading = ref(false)
  let latestUploadToken = 0

  const { files, open, reset } = useFileDialog({
    accept: "image/*",
    multiple: false,
  })

  const triggerUpload = (itemId: string) => {
    if (isUploading.value) return
    if (options.canUpload && !options.canUpload()) return
    itemIdToUpdate.value = itemId
    open()
  }

  watch(files, async (newFiles) => {
    if (!newFiles || newFiles.length === 0 || !itemIdToUpdate.value) return

    const file = newFiles.item(0)
    const itemId = itemIdToUpdate.value

    if (!file) return

    const res = validateImageFile(file)
    if (!res.ok) {
      toast.error(res.message)
      reset()
      itemIdToUpdate.value = null
      return
    }

    const uploadToken = ++latestUploadToken
    isUploading.value = true

    try {
      await options.onUpload(itemId, file)
    } catch (error) {
      console.error("[usePhotoUpload] Photo upload failed:", error)
    } finally {
      if (uploadToken === latestUploadToken) {
        reset()
        itemIdToUpdate.value = null
        isUploading.value = false
      }
    }
  })

  return {
    triggerUpload,
    isUploading,
  }
}
