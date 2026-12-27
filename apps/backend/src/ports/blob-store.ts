/**
 * Content-addressed blob storage over R2 or any portable object store.
 *
 * Use-case shaped rather than a generic object-store wrapper: every method exists because
 * something in this system needs exactly it, so no provider's assumptions leak through.
 */

/**
 * Blobs are segregated by kind: operator branding, template chunks, original template sources, and
 * derived products. `archives` and `tiles` hold canvas images older servers stored, from imports and
 * observations: nothing adds to them and nothing deletes them. Server archives carry the namespaces
 * in this order: append a new one, never insert it.
 */
export const BLOB_NAMESPACES = [
  'branding',
  'chunks',
  'sources',
  'archives',
  'tiles',
  'derived',
] as const

export type BlobNamespace = (typeof BLOB_NAMESPACES)[number]

export interface BlobListPage {
  /** Keys relative to the requested namespace, in the object store's stable listing order. */
  readonly keys: readonly string[]
  /** Opaque continuation token. Absent when the namespace scan is complete. */
  readonly cursor?: string
}

export interface BlobStore {
  /** Store one relative key. */
  put(namespace: BlobNamespace, key: string, bytes: Uint8Array): Promise<void>

  get(namespace: BlobNamespace, key: string): Promise<Uint8Array | null>

  /** Delete these content-addressed objects after the SQL store has proved they are unreferenced. */
  delete(namespace: BlobNamespace, keys: readonly string[]): Promise<void>

  /** Which of these hashes the store already holds, so publishing artwork writes only new ones. */
  hasAll(namespace: BlobNamespace, hashes: readonly string[]): Promise<ReadonlySet<string>>

  /** One bounded namespace page. The cursor is opaque and may only be passed back to this method. */
  list(namespace: BlobNamespace, options: { cursor?: string; limit: number }): Promise<BlobListPage>
}
