import { and, asc, inArray, sql } from 'drizzle-orm'
import { readByIds } from '../../adapters/relational-database.js'
import { RelationalStore } from '../../adapters/relational-store.js'
import { tileBlobObjects } from '../../db/schema.js'
import type { TileBlobObject, TileBlobStore } from './store.js'

/** Every state an object with bytes can be left in; servers once deleted those in the others. */
const READABLE = ['active', 'candidate', 'uploading'] as const

export class RelationalTileBlobStore extends RelationalStore implements TileBlobStore {
  async readTileBlob(hash: string): Promise<TileBlobObject | null> {
    return (await this.readTileBlobs([hash])).get(hash) ?? null
  }

  async readTileBlobs(hashes: readonly string[]): Promise<ReadonlyMap<string, TileBlobObject>> {
    const rows = await readByIds(this.database, hashes, (chunk) =>
      this.database
        .select({ blobKey: tileBlobObjects.blobKey, hash: tileBlobObjects.sha256 })
        .from(tileBlobObjects)
        .where(
          and(inArray(tileBlobObjects.sha256, chunk), inArray(tileBlobObjects.state, READABLE)),
        )
        .orderBy(
          sql`CASE ${tileBlobObjects.state} WHEN 'active' THEN 0 WHEN 'candidate' THEN 1 ELSE 2 END`,
          asc(tileBlobObjects.blobKey),
        ),
    )
    const objects = new Map<string, TileBlobObject>()
    for (const row of rows) if (!objects.has(row.hash)) objects.set(row.hash, row)
    return objects
  }
}
