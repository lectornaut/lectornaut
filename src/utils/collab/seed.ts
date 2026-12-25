import { digest } from "lib0/hash/sha256"
import * as Y from "yjs"

/**
 * Put a file's saved content into an empty shared document. Yjs merges by who
 * inserted what, so two people loading the same file as two different clients
 * would end up with its text twice. The load is therefore written by a client
 * id derived from the content: everyone loading the same content produces the
 * very same insert, which merges into one.
 */
export function seedDocument(
  ydoc: Y.Doc,
  content: string,
  write: (seed: Y.Doc) => void
): void {
  const seed = new Y.Doc()
  const hash = digest(new TextEncoder().encode(content))
  seed.clientID = new DataView(hash.buffer, hash.byteOffset).getUint32(0)
  seed.transact(() => write(seed))
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(seed))
  seed.destroy()
}
