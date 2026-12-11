import { describe, expect, it, vi } from 'vitest'

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void

/** `chrome.storage` with a local and a sync area, each announcing its changes as browsers do. */
const fakeChrome = () => {
  const listeners: Listener[] = []
  const area = (name: string) => {
    const items = new Map<string, unknown>()
    return {
      items,
      get: async () => Object.fromEntries(items),
      set: async (values: Record<string, string>) => {
        for (const [key, value] of Object.entries(values)) items.set(key, value)
        for (const listener of listeners)
          listener(
            Object.fromEntries(
              Object.entries(values).map(([key, value]) => [key, { newValue: value }]),
            ),
            name,
          )
      },
      remove: async (keys: string[]) => {
        for (const key of keys) items.delete(key)
        for (const listener of listeners)
          listener(Object.fromEntries(keys.map((key) => [key, {}])), name)
      },
    }
  }
  const local = area('local')
  const sync = area('sync')
  vi.stubGlobal('chrome', {
    storage: {
      local,
      sync,
      onChanged: { addListener: (listener: Listener) => listeners.push(listener) },
    },
  })
  return { local, sync }
}

describe('extension storage', () => {
  it('keeps synced keys in sync storage and everything else on the device', async () => {
    const { local, sync } = fakeChrome()
    const storage = await import('./storage.js')
    const changes = vi.fn()
    storage.onStoredStringsChange(changes)

    await storage.writeStoredStrings({
      'caelestis.sync.friend.1': '[1,"Ada"]',
      'caelestis.features': '{}',
    })

    expect([...sync.items.keys()]).toEqual(['caelestis.sync.friend.1'])
    expect([...local.items.keys()]).toEqual(['caelestis.features'])
    expect(await storage.loadStoredStrings()).toEqual({
      'caelestis.sync.friend.1': '[1,"Ada"]',
      'caelestis.features': '{}',
    })
    expect(changes).toHaveBeenCalledWith({ 'caelestis.sync.friend.1': '[1,"Ada"]' })

    await storage.writeStoredStrings({ 'caelestis.sync.friend.1': null })
    expect(sync.items.size).toBe(0)
    expect(changes).toHaveBeenLastCalledWith({ 'caelestis.sync.friend.1': null })
  })

  it('writes many synced keys in one call, since sync counts writes per call', async () => {
    const { sync } = fakeChrome()
    const storage = await import('./storage.js')
    const set = vi.spyOn(sync, 'set')
    const remove = vi.spyOn(sync, 'remove')
    const keys = Array.from({ length: 130 }, (_, index) => `caelestis.sync.friend.${index + 1}`)

    await storage.writeStoredStrings(Object.fromEntries(keys.map((key) => [key, '[]'])))
    expect(sync.items.size).toBe(130)
    await storage.writeStoredStrings(Object.fromEntries(keys.map((key) => [key, null])))

    expect(set).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledTimes(1)
    expect(sync.items.size).toBe(0)
  })
})
