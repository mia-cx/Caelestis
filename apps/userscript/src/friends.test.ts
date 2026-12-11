import { describe, expect, it, vi } from 'vitest'
import { syncItemBytes } from './stored-values.js'

const freshStore = async () => {
  vi.resetModules()
  const store = await import('./friends.js')
  store.loadFriends()
  return store
}

/** A friend with a long note full of quotes and non-ASCII, which costs most once escaped. */
const painter = (id: number) => ({
  id,
  name: `Painter ${id}`,
  note: `"griefed" the café ${'✿'.repeat(120)}`,
  tags: ['grief', 'café'],
  allianceId: id % 3,
  allianceName: id % 3 === 0 ? '' : 'Sky',
  equippedFlag: 0,
})

const manyFriends = (count: number) =>
  Array.from({ length: count }, (_, index) => painter(index + 1))

/** What browser sync carries: every synced key and its value. */
const syncedValues = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(localStorage).filter(([key]) => key.startsWith('caelestis.sync.')),
  )

const restoreSynced = (values: Record<string, string>): void => {
  for (const key of Object.keys(syncedValues())) localStorage.removeItem(key)
  for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
}

describe('friends storage', () => {
  it('keeps the synced friends within their share of sync, the rest on this device, and reads them back', async () => {
    const writer = await freshStore()
    const list = manyFriends(400)
    expect(writer.importFriends(list)).toBe(400)

    const synced = Object.entries(syncedValues())
    expect(synced.length).toBeGreaterThan(0)
    expect(synced.length).toBeLessThanOrEqual(writer.SYNCED_FRIENDS)
    const bytes = synced.reduce((total, [key, value]) => total + syncItemBytes(key, value), 0)
    expect(bytes).toBeLessThanOrEqual(writer.SYNCED_BYTES)
    expect(localStorage.getItem('caelestis.friends.unsynced')).not.toBeNull()

    const reader = await freshStore()
    expect(reader.friends()).toEqual(list)
  })

  it('gives back the unsynced key once the list fits the synced share again', async () => {
    const store = await freshStore()
    store.importFriends(manyFriends(400))

    for (const friend of manyFriends(400).slice(10)) store.removeFriend(friend.id)

    expect(Object.keys(syncedValues())).toHaveLength(10)
    expect(localStorage.getItem('caelestis.friends.unsynced')).toBeNull()
    expect((await freshStore()).friends()).toHaveLength(10)
  })

  it('keeps every synced friend on other devices when notes grow past the synced limit', async () => {
    const store = await freshStore()
    const short = manyFriends(130).map((friend) => ({ ...friend, note: '' }))
    store.importFriends(short)
    const before = Object.keys(syncedValues()).sort()

    const long = short.map((friend) => ({ ...friend, note: 'n'.repeat(250) }))
    store.importFriends(long)

    const synced = Object.entries(syncedValues())
    expect(synced.map(([key]) => key).sort()).toEqual(before)
    const bytes = synced.reduce((total, [key, value]) => total + syncItemBytes(key, value), 0)
    expect(bytes).toBeLessThanOrEqual(store.SYNCED_BYTES_MAX)
    // This device keeps every edit, including the ones that didn't fit.
    expect((await freshStore()).friends()).toEqual(long)
  })

  it('keeps changes to different friends made on two devices before either synced', async () => {
    const [ada, bo, cy] = [painter(1), painter(2), painter(3)]
    ;(await freshStore()).importFriends([ada, bo, cy])
    const before = syncedValues()

    /** What a device writes to sync while it edits on its own, as browser sync would send it. */
    const changesOn = async (edit: (store: Awaited<ReturnType<typeof freshStore>>) => void) => {
      restoreSynced(before)
      edit(await freshStore())
      const after = syncedValues()
      return Object.fromEntries(
        [...new Set([...Object.keys(before), ...Object.keys(after)])]
          .filter((key) => before[key] !== after[key])
          .map((key) => [key, after[key] ?? null]),
      )
    }
    const first = await changesOn((store) => store.saveFriend({ ...ada, note: 'edited here' }))
    const second = await changesOn((store) => store.removeFriend(cy.id))

    // Sync settles each key on its own, the last write winning.
    const merged: Record<string, string> = { ...before }
    for (const [key, value] of Object.entries({ ...first, ...second })) {
      if (value === null) delete merged[key]
      else merged[key] = value
    }
    restoreSynced(merged)

    expect((await freshStore()).friends()).toEqual([{ ...ada, note: 'edited here' }, bo])
  })
})
