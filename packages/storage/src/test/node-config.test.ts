import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeObjectStorage, nodeObjectStorage } from '../node.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const scratch = async () => {
  const directory = await mkdtemp(join(tmpdir(), 'caelestis-node-storage-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

describe('node storage selection', () => {
  it('keeps objects in the data directory, or in the object directory the operator chose', async () => {
    const data = await scratch()
    const bytes = new Uint8Array([1, 2, 3])
    await nodeObjectStorage({ DATA_DIRECTORY: data }).put('items/a', bytes)
    const reopened = nodeObjectStorage({ OBJECT_DIRECTORY: join(data, 'objects') })
    expect(await reopened.get('items/a')).toMatchObject({ bytes })
  })

  it('sends S3 requests to the configured bucket and region, and refuses unusable settings', async () => {
    const requests: IncomingMessage[] = []
    const endpoint = createServer((request, response) => {
      requests.push(request)
      response.writeHead(404, { 'content-type': 'application/xml' }).end()
    })
    endpoint.listen(0, '127.0.0.1')
    await once(endpoint, 'listening')
    cleanups.push(async () => void endpoint.close())
    const { port } = endpoint.address() as AddressInfo
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'caelestis-test')
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'caelestis-test-secret')

    const storage = nodeObjectStorage({
      OBJECT_STORAGE: 's3',
      S3_BUCKET: 'bucket',
      S3_REGION: 'eu-west-1',
      S3_ENDPOINT: `http://127.0.0.1:${port}`,
      S3_FORCE_PATH_STYLE: 'true',
    })
    cleanups.push(async () => closeObjectStorage(storage))
    expect(await storage.get('items/a')).toBeNull()
    const [request] = requests
    expect(request?.url).toMatch(/^\/bucket\/items\/a/)
    expect(request?.headers.authorization).toContain('/eu-west-1/s3/')

    // Settings it can't use refuse to start, rather than fall back.
    expect(() => nodeObjectStorage({ OBJECT_STORAGE: 's3' })).toThrow('S3_BUCKET')
    expect(() =>
      nodeObjectStorage({ OBJECT_STORAGE: 's3', S3_BUCKET: 'bucket', S3_FORCE_PATH_STYLE: 'yes' }),
    ).toThrow('S3_FORCE_PATH_STYLE')
    expect(() => nodeObjectStorage({ OBJECT_STORAGE: 'unknown' })).toThrow('Unsupported')
  })
})
