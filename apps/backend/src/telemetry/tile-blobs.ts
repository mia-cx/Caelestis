import type { BlobStore } from '../ports/index.js'
import type { TileBlobStore } from './blobs/store.js'

/**
 * A canvas image by its hash, from when servers stored one for every observation, or null. Nothing
 * adds images any more, and nothing deletes them: they are the only detailed record of the canvas
 * from before 10 December 2026.
 */
export const readTileBlob = async (
  ports: { readonly blobs: BlobStore; readonly sql: Pick<TileBlobStore, 'readTileBlob'> },
  hash: string,
): Promise<Uint8Array | null> => {
  const object = await ports.sql.readTileBlob(hash)
  const registered = object && (await ports.blobs.get('tiles', object.blobKey))
  // The oldest images lie under their bare hash, unregistered. One may have been registered since by
  // an upload that never finished, whose own key holds nothing.
  return registered ?? (object?.blobKey === hash ? null : ports.blobs.get('tiles', hash))
}
