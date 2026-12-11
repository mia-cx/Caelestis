import { describe, expect, it, vi } from 'vitest'
import { SYNC_ITEM_BYTES, syncItemBytes } from './stored-values.js'

const freshStore = async () => {
  vi.resetModules()
  const store = await import('./friends.js')
  store.loadFriends()
  return store
}

/** Friends with long notes full of quotes and non-ASCII, which cost most once escaped. */
const manyFriends = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `Painter ${index + 1}`,
    note: `"griefed" the café ${'✿'.repeat(120)}`,
    tags: ['grief', 'café'],
    allianceId: index % 3,
    allianceName: index % 3 === 0 ? '' : 'Sky',
    equippedFlag: 0,
  }))

const storedKeys = (prefix: string) =>
  Object.keys(localStorage).filter((key) => key.startsWith(prefix))

describe('friends storage', () => {
  it('spreads a long list over the synced keys within their limits and reads it back', async () => {
    const writer = await freshStore()
    const list = manyFriends(400)
    expect(writer.importFriends(list)).toBe(400)

    const synced = storedKeys('caelestis.sync.')
    expect(synced).toHaveLength(writer.SYNCED_KEYS)
    for (const key of synced) {
      expect(syncItemBytes(key, localStorage.getItem(key) ?? '')).toBeLessThanOrEqual(
        SYNC_ITEM_BYTES,
      )
    }
    // The rest stay on this device.
    expect(localStorage.getItem('caelestis.friends.unsynced')).not.toBeNull()

    const reader = await freshStore()
    expect(reader.friends()).toEqual(list)
  })

  it('gives back the unsynced key once the list fits the synced keys again', async () => {
    const store = await freshStore()
    store.importFriends(manyFriends(400))

    for (const friend of manyFriends(400).slice(10)) store.removeFriend(friend.id)

    expect(storedKeys('caelestis.sync.')).toEqual(['caelestis.sync.friends.0'])
    expect(localStorage.getItem('caelestis.friends.unsynced')).toBeNull()
    expect((await freshStore()).friends()).toHaveLength(10)
  })
})
