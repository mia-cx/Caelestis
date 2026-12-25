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
  // The oldest images were stored under their bare hash, before objects were registered.
  return ports.blobs.get('tiles', object?.blobKey ?? hash)
}
