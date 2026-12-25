import { expect, it } from 'vitest'
import { portableJobs } from '../src/server/jobs.js'
import { createTestBackend } from './support/backend.js'

it('keeps every stored canvas image through the periodic cleanup, referenced or not', async () => {
  const server = await createTestBackend()
  const [bare, generation] = ['a'.repeat(64), `${'b'.repeat(64)}/${crypto.randomUUID()}`]
  for (const key of [bare, generation]) await server.blobs.put('tiles', key, new Uint8Array([1]))
  // As a server that ran the collector left it: found, and due for deletion.
  await server.connection
    .prepare(
      `INSERT INTO tile_blob_objects (blob_key, sha256, state, discovered_at_ms, delete_attempts)
       VALUES (?, ?, 'candidate', 1, 0)`,
    )
    .bind(generation, 'b'.repeat(64))
    .run()
  const jobs = portableJobs(server, { season: 3 }, async () => {})
  await jobs.gc()
  await jobs.gc()
  expect((await server.blobs.list('tiles', { limit: 10 })).keys).toEqual([bare, generation])
})
