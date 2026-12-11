import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

it('sends the writes one run of page code makes to storage together', async () => {
  vi.resetModules()
  const { serveStorageBridge } = await import('./serve.js')
  const { connectStorageBridge } = await import('./connect.js')
  const { storeValue, syncStoredValues } = await import('../stored-values.js')
  // Happy DOM's `postMessage` neither names its source nor transfers ports, as browsers do.
  const handOver = (data: unknown, _origin: string, ports: MessagePort[] = []): void => {
    window.dispatchEvent(new MessageEvent('message', { data, source: window, ports }))
  }
  vi.spyOn(window, 'postMessage').mockImplementation(handOver as typeof window.postMessage)
  const writes: Record<string, string | null>[] = []
  serveStorageBridge('extension', {
    load: async () => ({}),
    write: async (changes) => {
      writes.push({ ...changes })
    },
  })
  await new Promise<void>((resolve) => connectStorageBridge('extension', () => resolve(), true))

  const keys = Array.from({ length: 130 }, (_, index) => `caelestis.sync.friend.${index + 1}`)
  for (const key of keys) storeValue(key, '[]')
  await syncStoredValues()

  expect(writes).toEqual([Object.fromEntries(keys.map((key) => [key, '[]']))])
})
