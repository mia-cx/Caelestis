/** Where a stored canvas image lies: its key relative to `tiles/`, the hash with a suffix or bare. */
export interface TileBlobObject {
  readonly blobKey: string
  readonly hash: string
}

/** The register of canvas images from when servers stored them. Nothing writes it any more. */
export interface TileBlobStore {
  /** The object holding a hash's bytes, if one is registered. */
  readTileBlob(hash: string): Promise<TileBlobObject | null>

  /** `readTileBlob` for many hashes in one database round trip, keyed by hash. */
  readTileBlobs(hashes: readonly string[]): Promise<ReadonlyMap<string, TileBlobObject>>
}
