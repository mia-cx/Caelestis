import { decodeMismatchMask, type TileCoord } from '@caelestis/shared'
import type { BlobStore } from '../ports/index.js'
import { BoundedCache, memoize } from '../runtime/bounded-cache.js'

/**
 * Everything a classification depends on. A version's chunks never change, so the chunk is
 * implied by the version and tile, and the key also names the derived mask object.
 */
export interface ClassificationKey {
  readonly templateId: string
  readonly versionId: string
  readonly tile: TileCoord
  readonly canvasHash: string
}

export const mismatchArtifactKey = ({
  templateId,
  versionId,
  tile,
  canvasHash,
}: ClassificationKey): string =>
  `mismatches/templates/${templateId}/versions/${versionId}/tiles/${tile.x}/${tile.y}/canvas/${canvasHash}.cmm`

/** A mask is a few bytes to a quarter megabyte, so many can be on their way at once. */
const MASK_WRITES_AT_ONCE = 8

/**
 * Masks this process has stored or read, by key, or is storing. Reporters often see one canvas at
 * the same moment, and share a single write. Forgetting one costs a repeated write of the same bytes.
 * Module scope, because concurrent requests in one Worker isolate share nothing else.
 */
const storedMasks = new BoundedCache<Promise<true>>({ maxEntries: 4_096 })

/**
 * A stored mismatch mask, or null when it is missing, does not decode, or cannot be read. A mask is
 * a derived copy, so a failed read is logged and never fails the work that wanted it.
 */
export const readMismatchArtifact = async (
  blobs: BlobStore,
  key: ClassificationKey,
): Promise<Uint8Array | null> => {
  const bytes = await blobs.get('derived', mismatchArtifactKey(key)).catch((error: unknown) => {
    console.error('failed to read derived mismatch artifact', error)
    return null
  })
  if (bytes === null || decodeMismatchMask(bytes) === null) {
    // Whatever this process stored under the key is gone or damaged, so the next one is written.
    storedMasks.delete(mismatchArtifactKey(key))
    return null
  }
  storedMasks.set(mismatchArtifactKey(key), Promise.resolve(true))
  return bytes
}

const storeMask = (blobs: BlobStore, key: string, bytes: Uint8Array): Promise<true> =>
  memoize(
    storedMasks,
    key,
    async () => {
      await blobs.put('derived', key, bytes)
      return true as const
    },
    () => 1,
  )

/**
 * Store the masks of one canvas observation, all of them or none known to be. The observation is
 * recorded only afterwards: from then on repairs, mismatch markers and later offers of the same
 * canvas read these masks, and nothing else says what its pixels were.
 */
export const storeMismatchArtifacts = async (
  blobs: BlobStore,
  masks: readonly { readonly key: ClassificationKey; readonly bytes: Uint8Array }[],
): Promise<void> => {
  for (let first = 0; first < masks.length; first += MASK_WRITES_AT_ONCE)
    await Promise.all(
      masks
        .slice(first, first + MASK_WRITES_AT_ONCE)
        .map(({ key, bytes }) => storeMask(blobs, mismatchArtifactKey(key), bytes)),
    )
}
