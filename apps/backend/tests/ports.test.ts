import { millis } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { MemoryBlobStore } from '../src/adapters/memory/memory-blob-store.js'
import { openMemoryDatabase } from '../src/node/memory-stores.js'
import { runTileBlobGc } from '../src/telemetry/tile-blobs.js'

class FailingOnceBlobStore extends MemoryBlobStore {
  private failed = false

  override async delete(
    namespace: 'chunks' | 'tiles' | 'derived' | 'archives',
    keys: readonly string[],
  ) {
    if (namespace === 'tiles' && !this.failed) {
      this.failed = true
      throw new Error(`temporary delete failure for ${keys.join(',')}`)
    }
    await super.delete(namespace, keys)
  }
}

describe('portable port contracts', () => {
  it('leaves a failed blob deletion fenced for the next bounded GC retry', async () => {
    const { sql } = openMemoryDatabase()
    const blobs = new FailingOnceBlobStore()
    const hash = 'b'.repeat(64)
    await blobs.put('tiles', hash, new Uint8Array([8]))

    expect((await runTileBlobGc({ sql, blobs }, { mode: 'delete', now: millis(10) })).failed).toBe(
      1,
    )
    expect(await blobs.get('tiles', hash)).toEqual(new Uint8Array([8]))
    expect(
      (await runTileBlobGc({ sql, blobs }, { mode: 'delete', now: millis(20) })).reclaimed,
    ).toBe(1)
    expect(await blobs.get('tiles', hash)).toBeNull()
  })
})
