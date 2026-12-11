import { log } from './debug.js'
import { notifyListeners, type Stop } from './listeners.js'
import {
  deleteStoredValue,
  onStoredValueChange,
  SYNC_ITEM_BYTES,
  SYNC_KEY_PREFIX,
  storedValue,
  storeValue,
  syncItemBytes,
} from './stored-values.js'

/**
 * The painter's friends: Wplace players they saved, each with a note and tags.
 *
 * The list is stored in the order friends were added, split across a few synced keys so it follows
 * the painter's browser account (see `SYNC_KEY_PREFIX`). Each key stays under the per-item limit,
 * and the list never takes more than `SYNCED_KEYS` keys of the budget it shares with layouts.
 * Friends past that stay on this device, under a key that never syncs.
 */

export interface Friend {
  /** Their Wplace user id. */
  readonly id: number
  readonly name: string
  readonly note: string
  readonly tags: readonly string[]
  /** 0 when they have no alliance. */
  readonly allianceId: number
  readonly allianceName: string
  /** Their flag, kept for Mr. Wplace's CSV. 0 for none. */
  readonly equippedFlag: number
}

/** Limits that keep any one friend well inside a synced item, escaped twice as stored. */
export const NAME_MAX = 100
export const NOTE_MAX = 500
export const TAG_MAX = 32
export const TAGS_MAX = 10

/** Tags are typed and exported as one comma-separated list, so a tag never holds a comma. */
const TAG_SEPARATOR = ','

const CHUNK_PREFIX = `${SYNC_KEY_PREFIX}friends.`
/**
 * How many synced keys the list may fill: 24 KB of the 100 KB sync budget, a few hundred friends.
 * Layouts keep the rest, at up to 50 synced layouts.
 */
export const SYNCED_KEYS = 3
const chunkKey = (index: number): string => `${CHUNK_PREFIX}${index}`
/** Friends past the synced keys, kept on this device. */
const UNSYNCED_KEY = 'caelestis.friends.unsynced'
const FRIEND_KEYS = [
  ...Array.from({ length: SYNCED_KEYS }, (_, index) => chunkKey(index)),
  UNSYNCED_KEY,
]

/** `text` cut to `max` characters, never splitting a surrogate pair. */
const clip = (text: string, max: number): string => [...text].slice(0, max).join('')

/** Tags from what a painter typed or a file held: split at commas, trimmed, each once. */
export const parseTags = (input: string | readonly string[]): string[] => {
  const parts = typeof input === 'string' ? [input] : input
  const seen = new Set<string>()
  const tags: string[] = []
  for (const part of parts.flatMap((each) => each.split(TAG_SEPARATOR))) {
    const tag = clip(part.trim(), TAG_MAX)
    const key = tag.toLocaleLowerCase()
    if (tag === '' || seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length === TAGS_MAX) break
  }
  return tags
}

/** `tags` as one line, as the tag field shows them and the CSV stores them. */
export const formatTags = (tags: readonly string[]): string => tags.join(`${TAG_SEPARATOR} `)

const whole = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/**
 * A friend from untrusted parts (another device's copy, an imported file), within the limits, or
 * null without a valid id and name.
 */
export const friendFrom = (parts: {
  readonly id?: unknown
  readonly name?: unknown
  readonly note?: unknown
  readonly tags?: unknown
  readonly allianceId?: unknown
  readonly allianceName?: unknown
  readonly equippedFlag?: unknown
}): Friend | null => {
  const id = whole(parts.id)
  const name = typeof parts.name === 'string' ? clip(parts.name.trim(), NAME_MAX) : ''
  if (id === null || id === 0 || name === '') return null
  const tags = Array.isArray(parts.tags)
    ? parseTags(parts.tags.filter((tag): tag is string => typeof tag === 'string'))
    : []
  return {
    id,
    name,
    note: typeof parts.note === 'string' ? clip(parts.note.trim(), NOTE_MAX) : '',
    tags,
    allianceId: whole(parts.allianceId) ?? 0,
    allianceName: typeof parts.allianceName === 'string' ? clip(parts.allianceName, NAME_MAX) : '',
    equippedFlag: whole(parts.equippedFlag) ?? 0,
  }
}

// ---- Stored form ------------------------------------------------------------------------------

/** One friend as stored: a tuple, which costs a fraction of an object's quoted keys. */
type StoredFriend = readonly [
  id: number,
  name: string,
  note: string,
  tags: readonly string[],
  allianceId: number,
  allianceName: string,
  equippedFlag: number,
]

const stored = (friend: Friend): StoredFriend => [
  friend.id,
  friend.name,
  friend.note,
  friend.tags,
  friend.allianceId,
  friend.allianceName,
  friend.equippedFlag,
]

const fromStored = (entry: unknown): Friend | null => {
  if (!Array.isArray(entry)) return null
  const [id, name, note, tags, allianceId, allianceName, equippedFlag] = entry
  return friendFrom({ id, name, note, tags, allianceId, allianceName, equippedFlag })
}

/**
 * `friends` as stored values: as many as fit in each synced key, in order, and the rest unsynced.
 * Keys with nothing to hold are absent.
 */
export const encodeFriends = (friends: readonly Friend[]): Map<string, string> => {
  const values = new Map<string, string>()
  let index = 0
  let chunk: StoredFriend[] = []
  for (const [at, friend] of friends.entries()) {
    const next = [...chunk, stored(friend)]
    if (syncItemBytes(chunkKey(index), JSON.stringify(next)) <= SYNC_ITEM_BYTES) {
      chunk = next
      continue
    }
    values.set(chunkKey(index), JSON.stringify(chunk))
    index += 1
    chunk = [stored(friend)]
    if (index === SYNCED_KEYS) {
      values.set(UNSYNCED_KEY, JSON.stringify(friends.slice(at).map(stored)))
      return values
    }
  }
  if (chunk.length > 0) values.set(chunkKey(index), JSON.stringify(chunk))
  return values
}

/** The friends `read` finds under the friend keys, in order, each id once. */
export const decodeFriends = (read: (key: string) => string | null): Friend[] => {
  const byId = new Map<number, Friend>()
  for (const key of FRIEND_KEYS) {
    let entries: unknown = null
    try {
      const text = read(key)
      entries = text === null ? null : JSON.parse(text)
    } catch (error) {
      log(`friends under ${key} unreadable: ${String(error)}`)
    }
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      const friend = fromStored(entry)
      if (friend !== null && !byId.has(friend.id)) byId.set(friend.id, friend)
    }
  }
  return [...byId.values()]
}

// ---- The list ---------------------------------------------------------------------------------

let list: readonly Friend[] = []
const listeners = new Set<() => void>()

const adopt = (next: readonly Friend[]): void => {
  list = next
  notifyListeners(listeners, 'friends listener failed')
}

const read = (): Friend[] => decodeFriends((key) => storedValue(key))

/** Store `next`, writing only the keys that changed, and tell every listener. */
const save = (next: readonly Friend[]): void => {
  const values = encodeFriends(next)
  try {
    for (const key of FRIEND_KEYS) {
      const value = values.get(key) ?? null
      if (storedValue(key) === value) continue
      if (value === null) deleteStoredValue(key)
      else storeValue(key, value)
    }
  } catch (error) {
    // Kept for this session.
    log(`friends not saved: ${String(error)}`)
  }
  adopt(next)
}

/** Every friend, in the order they were added. */
export const friends = (): readonly Friend[] => list

export const friendById = (id: number): Friend | undefined =>
  list.find((friend) => friend.id === id)

/** Add `friend`, or replace the one with its id where it stands. */
export const saveFriend = (friend: Friend): void => {
  const at = list.findIndex(({ id }) => id === friend.id)
  save(at === -1 ? [...list, friend] : list.map((each, index) => (index === at ? friend : each)))
}

export const removeFriend = (id: number): void => {
  save(list.filter((friend) => friend.id !== id))
}

/**
 * Add each of `incoming`, replacing a friend with the same id where it stands. Returns how many
 * were new.
 */
export const importFriends = (incoming: readonly Friend[]): number => {
  const next = [...list]
  let added = 0
  for (const friend of incoming) {
    const at = next.findIndex(({ id }) => id === friend.id)
    if (at === -1) {
      next.push(friend)
      added += 1
    } else next[at] = friend
  }
  save(next)
  return added
}

/** Run `listener` after the list changes, here or in another tab or device. */
export const onFriendsChange = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Read the stored list and follow changes made elsewhere. Returns how to stop following. */
export const loadFriends = (): Stop => {
  adopt(read())
  return onStoredValueChange((key) => {
    if (FRIEND_KEYS.includes(key)) adopt(read())
  })
}
