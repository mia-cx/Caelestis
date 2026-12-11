import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncItemBytes } from './stored-values.js'

const SYNCED = 'caelestis.sync.'
const DAY_MS = 24 * 60 * 60 * 1000

/** Browser sync: one value per synced key, the last write winning. */
type Cloud = Map<string, string>

/**
 * A device after a page load: its own friends module over its own storage. Its writes to synced
 * keys reach `cloud` at once; `pull` brings it what sync holds now, as the browser reports changes.
 */
const device = async (cloud: Cloud, local: ReadonlyMap<string, string> = new Map()) => {
  vi.resetModules()
  const storage = await import('./stored-values.js')
  const values = new Map([...local, ...cloud])
  const adopt = storage.useStoredValues(values, {
    persist: (key, value) => {
      if (!key.startsWith(SYNCED)) return
      if (value === null) cloud.delete(key)
      else cloud.set(key, value)
    },
    fetch: async () => Object.fromEntries(values),
  })
  const store = await import('./friends.js')
  store.loadFriends()
  return {
    store,
    pull: async () => {
      const keys = [...values.keys()].filter((key) => key.startsWith(SYNCED))
      adopt(
        Object.fromEntries(
          [...new Set([...keys, ...cloud.keys()])].map((key) => [key, cloud.get(key) ?? null]),
        ),
      )
      await Promise.resolve()
    },
    /** Hand this device one synced key's value, as sync delivers it. */
    receive: async (key: string, value: string) => {
      adopt({ [key]: value })
      await Promise.resolve()
    },
    /** The same device after a reload. */
    reload: () => device(cloud, new Map([...values].filter(([key]) => !key.startsWith(SYNCED)))),
  }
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

const syncedBytes = (cloud: Cloud): number =>
  [...cloud].reduce((total, [key, value]) => total + syncItemBytes(key, value), 0)

afterEach(() => {
  vi.useRealTimers()
})

describe('friends storage', () => {
  it('keeps the synced friends within their share of sync, the rest on this device, and reads them back', async () => {
    const cloud: Cloud = new Map()
    const writer = await device(cloud)
    const list = manyFriends(400)
    expect(writer.store.importFriends(list)).toBe(400)

    expect(cloud.size).toBeGreaterThan(0)
    expect(cloud.size).toBeLessThan(400)
    expect(syncedBytes(cloud)).toBeLessThanOrEqual(writer.store.SYNCED_BYTES)
    const notSynced = list.filter(({ id }) => !writer.store.isFriendSynced(id))
    expect(notSynced).toHaveLength(400 - cloud.size)

    expect((await writer.reload()).store.friends()).toEqual(list)
    // Another device sees only the synced friends.
    expect((await device(cloud)).store.friends()).toHaveLength(cloud.size)
  })

  it('brings friends kept on this device into sync once removals make room', async () => {
    const cloud: Cloud = new Map()
    const { store } = await device(cloud)
    store.importFriends(manyFriends(400))
    const kept = manyFriends(400).slice(390)
    expect(kept.some(({ id }) => !store.isFriendSynced(id))).toBe(true)

    for (const friend of manyFriends(390)) store.removeFriend(friend.id)

    expect(kept.every(({ id }) => store.isFriendSynced(id))).toBe(true)
    expect(syncedBytes(cloud)).toBeLessThanOrEqual(store.SYNCED_BYTES)
    expect((await device(cloud)).store.friends()).toEqual(kept)
  })

  it('keeps every synced friend on other devices when notes grow past the synced limit', async () => {
    const cloud: Cloud = new Map()
    const { store, reload } = await device(cloud)
    const short = manyFriends(130).map((friend) => ({ ...friend, note: '' }))
    store.importFriends(short)
    const before = [...cloud.keys()].sort()

    const long = short.map((friend) => ({ ...friend, note: 'n'.repeat(250) }))
    store.importFriends(long)

    expect([...cloud.keys()].sort()).toEqual(before)
    expect(syncedBytes(cloud)).toBeLessThanOrEqual(store.SYNCED_BYTES_MAX)
    expect(long.some(({ id }) => !store.isFriendSynced(id))).toBe(true)
    // This device keeps every edit, including the ones that didn't fit.
    expect((await reload()).store.friends()).toEqual(long)
  })

  it('lets a removed friend leave sync after 30 days', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 1) })
    const cloud: Cloud = new Map()
    const { store, reload } = await device(cloud)
    store.importFriends([painter(1), painter(2)])
    store.removeFriend(1)
    expect(cloud.has('caelestis.sync.friend.1')).toBe(true)

    vi.setSystemTime(Date.UTC(2026, 11, 1) + 31 * DAY_MS)
    await reload()

    expect([...cloud.keys()]).toEqual(['caelestis.sync.friend.2'])
  })

  it('reads friends stored before changes were stamped, edits held back here first', async () => {
    const tuple = (friend: ReturnType<typeof painter>) =>
      JSON.stringify([
        friend.id,
        friend.name,
        friend.note,
        friend.tags,
        friend.allianceId,
        friend.allianceName,
        friend.equippedFlag,
      ])
    const [ada, bo, cy] = [painter(1), painter(2), painter(3)]
    const cloud: Cloud = new Map([
      ['caelestis.sync.friend.1', tuple(ada)],
      ['caelestis.sync.friend.2', tuple(bo)],
    ])
    // Cy never joined sync, and clearing Ada's note didn't fit, so this device kept both.
    const held = { ...ada, note: '' }
    const local = new Map([['caelestis.friends.unsynced', `[${tuple(held)},${tuple(cy)}]`]])

    const { store, reload } = await device(cloud, local)
    expect(store.friends()).toEqual([held, bo, cy])
    store.saveFriend({ ...bo, note: 'edited' })

    const expected = [held, { ...bo, note: 'edited' }, cy]
    expect((await reload()).store.friends()).toEqual(expected)
    expect((await device(cloud)).store.friends()).toEqual(expected)
  })
})

describe('friends on two devices', () => {
  const [ada, bo, cy] = [painter(1), painter(2), painter(3)]

  /** Two devices that both hold Ada, Bo and Cy. */
  const twoDevices = async () => {
    const cloud: Cloud = new Map()
    const first = await device(cloud)
    first.store.importFriends([ada, bo, cy])
    return { cloud, first, second: await device(cloud) }
  }

  // Each device edits before it sees the other's change; the second write overwrites the first in
  // sync, the way browser sync settles a key.
  it.each([
    {
      why: 'edits to different friends both stay',
      onFirst: (store: Store) => store.saveFriend({ ...ada, note: 'edited here' }),
      onSecond: (store: Store) => store.removeFriend(cy.id),
      result: [{ ...ada, note: 'edited here' }, bo],
    },
    {
      why: 'edits to different fields of one friend both stay',
      onFirst: (store: Store) => store.saveFriend({ ...ada, note: 'edited here' }),
      onSecond: (store: Store) => store.saveFriend({ ...ada, tags: ['crew'] }),
      result: [{ ...ada, note: 'edited here', tags: ['crew'] }, bo, cy],
    },
    {
      why: 'the later edit to one field wins',
      onFirst: (store: Store) => store.saveFriend({ ...ada, note: 'first' }),
      onSecond: (store: Store) => store.saveFriend({ ...ada, note: 'second' }),
      result: [{ ...ada, note: 'second' }, bo, cy],
    },
    {
      why: 'a removal beats an older edit',
      onFirst: (store: Store) => store.saveFriend({ ...ada, note: 'edited here' }),
      onSecond: (store: Store) => store.removeFriend(ada.id),
      result: [bo, cy],
    },
  ])('$why', async ({ onFirst, onSecond, result }) => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 1) })
    const { first, second } = await twoDevices()
    onFirst(first.store)
    vi.advanceTimersByTime(1000)
    onSecond(second.store)

    await first.pull()
    await second.pull()

    expect(first.store.friends()).toEqual(result)
    expect(second.store.friends()).toEqual(result)
    expect((await first.reload()).store.friends()).toEqual(result)
  })

  it('drops a friend another device removed, even with an edit held back here', async () => {
    const cloud: Cloud = new Map()
    const first = await device(cloud)
    const short = manyFriends(130).map((friend) => ({ ...friend, note: '' }))
    first.store.importFriends(short)
    const second = await device(cloud)
    first.store.importFriends(short.map((friend) => ({ ...friend, note: 'n'.repeat(250) })))
    const held = short.find(({ id }) => !first.store.isFriendSynced(id))
    if (held === undefined) throw new Error('No edit held back')

    second.store.removeFriend(held.id)
    await first.pull()

    expect(first.store.friendById(held.id)).toBeUndefined()
    // A later save here doesn't bring them back.
    first.store.saveFriend({ ...painter(1), note: 'later' })
    await second.pull()
    expect(second.store.friendById(held.id)).toBeUndefined()
    expect((await first.reload()).store.friendById(held.id)).toBeUndefined()
  })

  it('lands the same when a change arrives twice, late, or out of order', async () => {
    const { cloud, first } = await twoDevices()
    const key = 'caelestis.sync.friend.1'
    first.store.saveFriend({ ...ada, note: 'one' })
    const older = cloud.get(key) ?? ''
    first.store.saveFriend({ ...ada, note: 'one', tags: ['crew'] })
    const newer = cloud.get(key) ?? ''

    const third = await device(new Map())
    await third.receive(key, newer)
    await third.receive(key, older)
    await third.receive(key, newer)

    expect(third.store.friends()).toEqual([{ ...ada, note: 'one', tags: ['crew'] }])
  })
})

type Store = typeof import('./friends.js')
