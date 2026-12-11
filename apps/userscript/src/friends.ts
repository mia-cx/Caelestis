import { log } from './debug.js'
import { notifyListeners, type Stop } from './listeners.js'
import {
  deleteStoredValue,
  onStoredValueChange,
  SYNC_KEY_PREFIX,
  storedKeys,
  storedValue,
  storeValue,
  syncItemBytes,
} from './stored-values.js'

/**
 * The painter's friends: Wplace players they saved, each with a note and tags.
 *
 * Each friend is stored under their own synced key, so the list follows the painter's browser
 * account (see `SYNC_KEY_PREFIX`). Browser sync settles conflicts per key, last writer wins, so a
 * key per friend means edits to different friends on two devices never discard each other; only
 * two edits to the same friend do. The synced friends stay inside `SYNCED_BYTES` and
 * `SYNCED_FRIENDS` of the budget they share with layouts. Friends past that stay on this device,
 * under one key that never syncs.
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

const FRIEND_PREFIX = `${SYNC_KEY_PREFIX}friend.`
/**
 * The share of the sync budget friends may fill: 24 KB of its 100 KB, and 400 of its 512 items,
 * a couple of hundred friends with typical notes. Layouts keep the rest, at up to 50 synced
 * layouts. Two devices adding friends at the same time can each fill the last of the share, so it
 * stays well clear of the browser's limits.
 *
 * The share decides which friends start syncing. Only removing a friend deletes their synced key,
 * since a key dropped here is a friend gone on every other device. Edits to synced friends sync
 * while they fit `SYNCED_BYTES_MAX`; past it, the synced copy stays as it was and the edit stays on
 * this device.
 */
export const SYNCED_BYTES = 24 * 1024
export const SYNCED_BYTES_MAX = 32 * 1024
export const SYNCED_FRIENDS = 400
const friendKey = (id: number): string => `${FRIEND_PREFIX}${id}`
/** Friends past the synced share, kept on this device. */
const UNSYNCED_KEY = 'caelestis.friends.unsynced'
const isFriendKey = (key: string): boolean => key.startsWith(FRIEND_PREFIX) || key === UNSYNCED_KEY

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
 * `friends` as stored values: each under their own synced key, and every friend whose synced key
 * doesn't hold them as they are together under the unsynced key. Unchanged synced friends keep
 * their keys, edits to synced friends sync within `SYNCED_BYTES_MAX` and otherwise leave the synced
 * copy as it was, and other friends join sync, in order, while the share has room. A friend's
 * limits keep any one key well under the browser's per-item limit.
 */
const encodeFriends = (friends: readonly Friend[]): Map<string, string> => {
  const entries = friends.map((friend) => {
    const key = friendKey(friend.id)
    const value = JSON.stringify(stored(friend))
    const now = storedValue(key)
    return { friend, key, value, now, rank: now === value ? 0 : now === null ? 2 : 1 }
  })
  const values = new Map<string, string>()
  // What sync holds of these friends now; each change below adds only what it grows by.
  let bytes = entries.reduce(
    (sum, { key, now }) => sum + (now === null ? 0 : syncItemBytes(key, now)),
    0,
  )
  const byRank = [...entries].sort((left, right) => left.rank - right.rank)
  for (const { key, value, now, rank } of byRank) {
    const growth = syncItemBytes(key, value) - (now === null ? 0 : syncItemBytes(key, now))
    const limit = rank === 2 ? SYNCED_BYTES : SYNCED_BYTES_MAX
    const fits =
      rank === 0 || (bytes + growth <= limit && (rank === 1 || values.size < SYNCED_FRIENDS))
    if (fits) {
      values.set(key, value)
      bytes += growth
    } else if (now !== null) values.set(key, now)
  }
  const unsynced = entries
    .filter(({ key, value }) => values.get(key) !== value)
    .map(({ friend }) => stored(friend))
  if (unsynced.length > 0) values.set(UNSYNCED_KEY, JSON.stringify(unsynced))
  return values
}

const parsed = (key: string): unknown => {
  try {
    const text = storedValue(key)
    return text === null ? null : JSON.parse(text)
  } catch (error) {
    log(`friends under ${key} unreadable: ${String(error)}`)
    return null
  }
}

/**
 * The stored friends, each id once: the synced ones by id, so every device reads the same order,
 * then the ones kept on this device. A friend in both is the edit this device couldn't sync, so
 * this device's copy wins.
 */
const read = (): Friend[] => {
  const synced = storedKeys(FRIEND_PREFIX)
    .map((key) => fromStored(parsed(key)))
    .filter((friend) => friend !== null)
    .sort((left, right) => left.id - right.id)
  const local = parsed(UNSYNCED_KEY)
  const byId = new Map(synced.map((friend) => [friend.id, friend]))
  for (const entry of Array.isArray(local) ? local : []) {
    const friend = fromStored(entry)
    if (friend !== null) byId.set(friend.id, friend)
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

/**
 * Store `next`, writing only the keys that changed, and tell every listener. Every key another
 * device added has already reached `list`, so a key `next` lacks is one removed here.
 */
const save = (next: readonly Friend[]): void => {
  const values = encodeFriends(next)
  try {
    for (const key of new Set([...storedKeys(FRIEND_PREFIX), UNSYNCED_KEY, ...values.keys()])) {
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

/** Every friend, the synced ones first, so they keep their place in the synced share. */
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
    if (isFriendKey(key)) adopt(read())
  })
}
