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
 * account (see `SYNC_KEY_PREFIX`), and this device keeps its own copy of every friend under one key
 * that never syncs. Browser sync settles each key on its own, last writer wins, so two devices that
 * change one friend at once overwrite each other's write. The copies reconcile the way Spaar's sync
 * does: every change is stamped (see `Stamp`), and a device that reads another device's write merges
 * it into its own copy, keeping the newer write of each group of fields, and writes the result back.
 * Edits to different groups of one friend on two devices both survive, and a change that arrives
 * twice, late or out of order lands the same.
 *
 * Removing a friend leaves a stamped tombstone (see `TOMBSTONE_MS`), so the removal beats every
 * older edit, including one another device holds back. The synced friends stay inside
 * `SYNCED_BYTES` and `SYNCED_FRIENDS` of the budget they share with layouts. Friends past that, and
 * edits that don't fit, stay on this device and show as not synced.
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
 * The share decides which friends start syncing. No budget ever deletes a synced key, since a key
 * dropped here is a friend gone on every other device. Edits to synced friends sync while they fit
 * `SYNCED_BYTES_MAX`; past it, the synced copy stays as it was and the edit stays on this device.
 * A removal always syncs: its tombstone is smaller than the friend it replaces.
 */
export const SYNCED_BYTES = 24 * 1024
export const SYNCED_BYTES_MAX = 32 * 1024
export const SYNCED_FRIENDS = 400
const friendKey = (id: number): string => `${FRIEND_PREFIX}${id}`
/** This device's copy of every friend, removed ones included. It never syncs. */
const DEVICE_KEY = 'caelestis.friends'
/** Where friends past the synced share were kept before this device kept a copy of every friend. */
const LEGACY_KEY = 'caelestis.friends.unsynced'
const isFriendKey = (key: string): boolean =>
  key.startsWith(FRIEND_PREFIX) || key === DEVICE_KEY || key === LEGACY_KEY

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

type FriendParts = { readonly [Field in keyof Friend]?: unknown }

/** A friend's fields from untrusted parts, within the limits, empty where a part is missing. */
const fieldsFrom = (parts: FriendParts): Omit<Friend, 'id'> => ({
  name: typeof parts.name === 'string' ? clip(parts.name.trim(), NAME_MAX) : '',
  note: typeof parts.note === 'string' ? clip(parts.note.trim(), NOTE_MAX) : '',
  tags: Array.isArray(parts.tags)
    ? parseTags(parts.tags.filter((tag): tag is string => typeof tag === 'string'))
    : [],
  allianceId: whole(parts.allianceId) ?? 0,
  allianceName: typeof parts.allianceName === 'string' ? clip(parts.allianceName, NAME_MAX) : '',
  equippedFlag: whole(parts.equippedFlag) ?? 0,
})

/**
 * A friend from untrusted parts (another device's copy, an imported file), within the limits, or
 * null without a valid id and name.
 */
export const friendFrom = (parts: FriendParts): Friend | null => {
  const id = whole(parts.id)
  const fields = fieldsFrom(parts)
  return id === null || id === 0 || fields.name === '' ? null : { id, ...fields }
}

// ---- Stamped changes --------------------------------------------------------------------------

/**
 * When a group of a friend's fields was last written: a hybrid logical clock folded into one
 * number, so it costs a few bytes of the sync budget. It counts milliseconds since `STAMP_EPOCH`,
 * and every new stamp is later than each stamp this device has seen, so an edit made after reading
 * another device's change sorts after it. Two devices can still stamp one group with the same
 * number; the greater value then wins, the same on both.
 */
type Stamp = number
const STAMP_EPOCH = Date.UTC(2026, 0, 1)
/** The stamp of friends stored before stamps existed: older than every stamped change. */
const UNSTAMPED = 1
let clock: Stamp = 0
const sinceEpoch = (): Stamp => Date.now() - STAMP_EPOCH
const tick = (): Stamp => {
  clock = Math.max(clock + 1, sinceEpoch())
  return clock
}

/** A group of fields and the stamp of its last write. Stamp 0 means never written. */
interface Slot<Value> {
  readonly stamp: Stamp
  readonly value: Value
}

type Profile = Pick<Friend, 'name' | 'allianceId' | 'allianceName' | 'equippedFlag'>
/** Built in one key order, so equal profiles compare equal as JSON. */
const profileOf = ({ name, allianceId, allianceName, equippedFlag }: Profile): Profile => ({
  name,
  allianceId,
  allianceName,
  equippedFlag,
})

/**
 * A friend as this device knows them, in groups that merge on their own: what Wplace says about
 * them, the note, the tags, and whether the painter removed them.
 */
interface Entry {
  readonly id: number
  readonly profile: Slot<Profile>
  readonly note: Slot<string>
  readonly tags: Slot<readonly string[]>
  /** `true` once removed, `false` once added back; stamp 0 while never removed. */
  readonly removed: Slot<boolean>
}

const BLANK: Omit<Entry, 'id'> = {
  profile: {
    stamp: 0,
    value: profileOf({ name: '', allianceId: 0, allianceName: '', equippedFlag: 0 }),
  },
  note: { stamp: 0, value: '' },
  tags: { stamp: 0, value: [] },
  removed: { stamp: 0, value: false },
}

const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right)

/** The write that wins: the later stamp, or on a tie the greater value, so every device agrees. */
const newer = <Value>(left: Slot<Value>, right: Slot<Value>): Slot<Value> =>
  right.stamp > left.stamp ||
  (right.stamp === left.stamp && JSON.stringify(right.value) > JSON.stringify(left.value))
    ? right
    : left

/**
 * `entry` without the groups written before its last removal or return. A removed friend keeps
 * only edits made after the removal on a device that hadn't seen it yet, so a tombstone stays
 * small. Adding a friend back writes every group again, so a dropped group never shows.
 */
const settled = (entry: Entry): Entry => {
  const since = entry.removed.stamp
  const cut = <Value>(slot: Slot<Value>, blank: Slot<Value>): Slot<Value> =>
    slot.stamp < since ? blank : slot
  return {
    ...entry,
    profile: cut(entry.profile, BLANK.profile),
    note: cut(entry.note, BLANK.note),
    tags: cut(entry.tags, BLANK.tags),
  }
}

/** Both copies of one friend as one: the newer write of each group. Idempotent and order-free. */
const merged = (left: Entry, right: Entry): Entry =>
  settled({
    id: left.id,
    profile: newer(left.profile, right.profile),
    note: newer(left.note, right.note),
    tags: newer(left.tags, right.tags),
    removed: newer(left.removed, right.removed),
  })

/** Every friend this device knows, removed ones included, by id. */
const entries = new Map<number, Entry>()

/**
 * Record `next` as this device's edits: every group of a listed friend that changed takes a new
 * stamp, a friend added back takes one on every group, and a friend missing from `next` is
 * removed. The edits share one stamp, so a friend added back has no group older than their return.
 */
const record = (next: readonly Friend[]): void => {
  let stamp: Stamp | undefined
  const now = (): Stamp => (stamp ??= tick())
  const kept = new Set<number>()
  for (const friend of next) {
    kept.add(friend.id)
    const before = entries.get(friend.id)
    const back = before === undefined || before.removed.value
    const write = <Value>(slot: Slot<Value>, value: Value): Slot<Value> =>
      !back && same(slot.value, value) ? slot : { stamp: now(), value }
    entries.set(friend.id, {
      id: friend.id,
      profile: write(before?.profile ?? BLANK.profile, profileOf(friend)),
      note: write(before?.note ?? BLANK.note, friend.note),
      tags: write(before?.tags ?? BLANK.tags, friend.tags),
      removed: before?.removed.value
        ? { stamp: now(), value: false }
        : (before?.removed ?? BLANK.removed),
    })
  }
  for (const [id, entry] of entries) {
    if (kept.has(id) || entry.removed.value) continue
    entries.set(id, settled({ ...entry, removed: { stamp: now(), value: true } }))
  }
}

/**
 * How long a removed friend's tombstone stays: long enough for every device in regular use to see
 * the removal. Past it, the tombstone leaves sync and this device, and a device that stayed away
 * longer than this may add the friend back.
 */
const TOMBSTONE_MS = 30 * 24 * 60 * 60 * 1000
const expired = (entry: Entry): boolean =>
  entry.removed.value && sinceEpoch() - entry.removed.stamp > TOMBSTONE_MS

// ---- Stored form ------------------------------------------------------------------------------

/**
 * One friend as stored: their fields as a tuple, which costs a fraction of an object's quoted keys,
 * then their stamps. The latest stamp comes first, then how much older each group's stamp is: 0 for
 * groups saved together, and left out at the end. The removal's age follows once they were
 * ever removed, and a trailing 1 marks them removed. Friends stored before stamps have only the
 * fields, and read as `UNSTAMPED`.
 *
 * A removed friend with no later edits is a tombstone, `[id, stamp]`, smaller than any friend.
 */
type StoredFriend =
  | readonly [
      id: number,
      name: string,
      note: string,
      tags: readonly string[],
      allianceId: number,
      allianceName: string,
      equippedFlag: number,
      latest: Stamp,
      ...ages: number[],
    ]
  | readonly [id: number, removed: Stamp]

const stored = ({ id, profile, note, tags, removed }: Entry): StoredFriend => {
  const groups = [profile, note, tags]
  if (removed.value && groups.every(({ stamp }) => stamp === 0)) return [id, removed.stamp]
  const latest = Math.max(removed.stamp, ...groups.map(({ stamp }) => stamp))
  const ages = groups.map(({ stamp }) => latest - stamp)
  if (removed.stamp > 0) ages.push(latest - removed.stamp)
  else while (ages.at(-1) === 0) ages.pop()
  if (removed.value) ages.push(1)
  const { name, allianceId, allianceName, equippedFlag } = profile.value
  return [id, name, note.value, tags.value, allianceId, allianceName, equippedFlag, latest, ...ages]
}

/** A stored friend, read as stamped `unstamped` when stored before stamps existed. */
const fromStored = (entry: unknown, unstamped = UNSTAMPED): Entry | null => {
  if (!Array.isArray(entry)) return null
  const id = whole(entry[0])
  if (id === null || id === 0) return null
  if (entry.length === 2) {
    const stamp = whole(entry[1])
    return stamp === null ? null : { id, ...BLANK, removed: { stamp, value: true } }
  }
  const [, name, note, tags, allianceId, allianceName, equippedFlag, latest = unstamped, ...ages] =
    entry
  const top = whole(latest)
  const stampAt = (age: unknown): Stamp | null => {
    const ago = whole(age)
    return top === null || ago === null || ago > top ? null : top - ago
  }
  const [profileAt, noteAt, tagsAt, removedAt] = [0, 0, 0, top].map((never, at) =>
    stampAt(ages[at] ?? never),
  )
  const fields = fieldsFrom({ name, note, tags, allianceId, allianceName, equippedFlag })
  const removed = ages[4] === 1
  if (profileAt == null || noteAt == null || tagsAt == null || removedAt == null) return null
  if (!removed && fields.name === '') return null
  return settled({
    id,
    profile: { stamp: profileAt, value: profileOf(fields) },
    note: { stamp: noteAt, value: fields.note },
    tags: { stamp: tagsAt, value: fields.tags },
    removed: { stamp: removedAt, value: removed },
  })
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

/** Merge everything stored into this device's copy: its own key and every synced friend. */
const absorb = (): void => {
  const listAt = (key: string): unknown[] => {
    const list = parsed(key)
    return Array.isArray(list) ? list : []
  }
  const found = [
    ...listAt(DEVICE_KEY).map((raw) => fromStored(raw)),
    // Edits this device held back before stamps existed: newer than their synced copy.
    ...listAt(LEGACY_KEY).map((raw) => fromStored(raw, UNSTAMPED + 1)),
    ...storedKeys(FRIEND_PREFIX).map((key) => fromStored(parsed(key))),
  ]
  for (const entry of found) {
    if (entry === null) continue
    const before = entries.get(entry.id)
    entries.set(entry.id, before === undefined ? entry : merged(before, entry))
    const { profile, note, tags, removed } = entry
    clock = Math.max(clock, profile.stamp, note.stamp, tags.stamp, removed.stamp)
  }
}

const byId = (left: { id: number }, right: { id: number }): number => left.id - right.id

/**
 * What to store: this device's copy of every friend, and each friend under their own synced key.
 * Unchanged synced friends keep their keys, and a removal of a synced friend always syncs. Edits to
 * synced friends sync while the synced friends fit `SYNCED_BYTES_MAX`, and otherwise leave the
 * synced copy as it was. Other friends join sync, by id, while the share has room; a friend removed
 * before joining never does. Also returns the friends whose synced key doesn't hold them as they are.
 */
const encodeFriends = (): { values: Map<string, string>; unsynced: Set<number> } => {
  const all = [...entries.values()].sort(byId)
  const rows = all.map((entry) => {
    const key = friendKey(entry.id)
    const value = JSON.stringify(stored(entry))
    const now = storedValue(key)
    const removed = entry.removed.value
    // 0: stays as stored, or a removal; 1: an edit; 2: joins sync; 3: stays on this device.
    const rank = now === value || (removed && now !== null) ? 0 : now !== null ? 1 : removed ? 3 : 2
    return { entry, key, value, now, rank }
  })
  const values = new Map<string, string>()
  // What sync holds of these friends now; each change below adds only what it grows by.
  let bytes = rows.reduce(
    (sum, { key, now }) => sum + (now === null ? 0 : syncItemBytes(key, now)),
    0,
  )
  const byRank = [...rows].sort((left, right) => left.rank - right.rank)
  for (const { key, value, now, rank } of byRank) {
    if (rank === 3) continue
    const growth = syncItemBytes(key, value) - (now === null ? 0 : syncItemBytes(key, now))
    const limit = rank === 2 ? SYNCED_BYTES : SYNCED_BYTES_MAX
    const fits =
      rank === 0 || (bytes + growth <= limit && (rank === 1 || values.size < SYNCED_FRIENDS))
    if (fits) {
      values.set(key, value)
      bytes += growth
    } else if (now !== null) values.set(key, now)
  }
  const unsynced = new Set(
    rows
      .filter(({ entry, key, value }) => !entry.removed.value && values.get(key) !== value)
      .map(({ entry }) => entry.id),
  )
  values.set(DEVICE_KEY, JSON.stringify(all.map(stored)))
  return { values, unsynced }
}

// ---- The list ---------------------------------------------------------------------------------

let list: readonly Friend[] = []
let unsynced = new Set<number>()
const listeners = new Set<() => void>()

/**
 * Drop expired tombstones, store what changed, and tell every listener. Every stored friend has
 * been merged into `entries` first, so a write never loses another device's change.
 */
const persist = (): void => {
  const gone = [...entries.values()].filter(expired).map(({ id }) => id)
  for (const id of gone) entries.delete(id)
  const encoded = encodeFriends()
  try {
    for (const key of [LEGACY_KEY, ...gone.map(friendKey)]) {
      if (storedValue(key) !== null) deleteStoredValue(key)
    }
    for (const [key, value] of encoded.values) {
      if (storedValue(key) !== value) storeValue(key, value)
    }
  } catch (error) {
    // Kept for this session.
    log(`friends not saved: ${String(error)}`)
  }
  unsynced = encoded.unsynced
  list = [...entries.values()]
    .filter(({ removed }) => !removed.value)
    .sort(byId)
    .map(({ id, profile, note, tags }) => ({
      id,
      ...profile.value,
      note: note.value,
      tags: tags.value,
    }))
  notifyListeners(listeners, 'friends listener failed')
}

const save = (next: readonly Friend[]): void => {
  record(next)
  persist()
}

/** Every friend, by id. */
export const friends = (): readonly Friend[] => list

export const friendById = (id: number): Friend | undefined =>
  list.find((friend) => friend.id === id)

/** Whether sync holds this friend as this device has them; false for friends kept only here. */
export const isFriendSynced = (id: number): boolean => !unsynced.has(id)

/** Add `friend`, or replace the one with its id. */
export const saveFriend = (friend: Friend): void => {
  const at = list.findIndex(({ id }) => id === friend.id)
  save(at === -1 ? [...list, friend] : list.map((each, index) => (index === at ? friend : each)))
}

export const removeFriend = (id: number): void => {
  save(list.filter((friend) => friend.id !== id))
}

/** Add each of `incoming`, replacing a friend with the same id. Returns how many were new. */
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

/**
 * Read the stored friends, write back what this device knows that storage lacks, and merge changes
 * made elsewhere as they arrive. A batch of changes is merged once, after its last key. Returns how
 * to stop following.
 */
export const loadFriends = (): Stop => {
  absorb()
  persist()
  let queued = false
  return onStoredValueChange((key) => {
    if (!isFriendKey(key) || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      absorb()
      persist()
    })
  })
}
