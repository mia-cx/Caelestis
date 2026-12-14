/**
 * Caelestis's stored values: the small string records that outlive a page load, such as settings,
 * connected servers and their tokens.
 *
 * Every module reads and writes them here, under the same key names in every build, so a value
 * written by one build is found by another. Both builds keep them where wplace's own scripts cannot
 * read them, the userscript in the manager's `GM_*` storage and the extension in
 * `chrome.storage.local`, and serve a snapshot to Caelestis in the page over the storage bridge
 * (see `useStoredValues`). A userscript that has to stay in its manager's world reads `GM_*` storage
 * directly. Without either (tests) they fall back to `localStorage`.
 *
 * Each call can throw where the underlying storage does, such as `localStorage` in a private
 * window, so callers keep their own fallback for a failed read or write.
 */

interface StoredValues {
  get(key: string): string | null
  set(key: string, value: string): void
  delete(key: string): void
  keys(): string[]
}

const manager = globalThis as typeof globalThis & {
  GM_getValue?: (key: string, fallback: null) => unknown
  GM_setValue?: (key: string, value: string) => void
  GM_deleteValue?: (key: string) => void
  GM_listValues?: () => string[]
  GM_addValueChangeListener?: (
    key: string,
    listener: (key: string, before: unknown, after: unknown, remote: boolean) => void,
  ) => unknown
}

/**
 * The userscript manager's `GM_*` storage, read and written directly. Without any manager storage,
 * as in a page-world dev harness or a test, `localStorage` stands in.
 */
export const managerValues: StoredValues = {
  get(key) {
    if (typeof manager.GM_getValue !== 'function') return localStorage.getItem(key)
    const value = manager.GM_getValue(key, null)
    return typeof value === 'string' ? value : null
  },
  set(key, value) {
    if (typeof manager.GM_setValue === 'function') manager.GM_setValue(key, value)
    else localStorage.setItem(key, value)
  },
  delete(key) {
    if (typeof manager.GM_deleteValue === 'function') manager.GM_deleteValue(key)
    else localStorage.removeItem(key)
  },
  keys() {
    if (typeof manager.GM_listValues === 'function') return manager.GM_listValues()
    return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')
  },
}

/**
 * Whether the manager's storage can be served over the storage bridge: it needs listing for the
 * snapshot. `localStorage` always can.
 */
export const canServeManagerStorage = (): boolean =>
  manager.GM_getValue === undefined || manager.GM_listValues !== undefined

/** Run `listener` with each value another tab writes to `key` in the manager's storage. */
export const watchManagerValue = (key: string, listener: (value: string | null) => void): void => {
  manager.GM_addValueChangeListener?.(key, (_key, _before, after, remote) => {
    if (remote) listener(typeof after === 'string' ? after : null)
  })
}

let backing = managerValues
/** Brings this context up to date with storage; the manager's storage always is. */
let sync = (): Promise<void> => Promise.resolve()
const changeListeners = new Set<(key: string) => void>()

/**
 * Run `listener` with the key of each value changed somewhere else, such as the extension's toolbar
 * popup or another tab. Only a bridged copy reports these; this context's own writes never do.
 * Returns a function that stops listening.
 */
export const onStoredValueChange = (listener: (key: string) => void): (() => void) => {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

/**
 * Settle once this context's writes are stored and its values match storage. Rejects, leaving
 * values as they were, when storage could not be read or one of those writes failed.
 *
 * Read directly, the manager's storage is shared and synchronous, so it is always settled. A
 * bridged snapshot is not: a tab that reads values another tab shares under a Web Lock, such as the
 * claim journal, syncs after taking the lock and again before releasing it.
 */
export const syncStoredValues = (): Promise<void> => sync()

/**
 * Serve stored values from `values`, reporting each write to `persist` (`null` for a delete) and
 * reading all of storage again through `fetch`.
 *
 * The storage bridge calls this before anything reads a value, with a map that stays empty until its
 * storage has loaded, so an early read returns the default rather than a page-readable fallback.
 * Returns the function that applies changes made elsewhere: it updates `values` and tells the
 * `onStoredValueChange` listeners about each key whose value actually changed.
 */
export const useStoredValues = (
  values: Map<string, string>,
  storage: {
    readonly persist: (key: string, value: string | null) => void
    /** Every stored value, read after this context's earlier writes were stored; rejects when not. */
    readonly fetch: () => Promise<Record<string, string>>
    /** Told each read of a key `values` lacks, so storage can report it once another tab writes it. */
    readonly watch?: (key: string) => void
  },
): ((changes: Readonly<Record<string, string | null>>) => void) => {
  backing = {
    get(key) {
      const value = values.get(key)
      if (value === undefined) storage.watch?.(key)
      return value ?? null
    },
    set(key, value) {
      values.set(key, value)
      storage.persist(key, value)
    },
    delete(key) {
      values.delete(key)
      storage.persist(key, null)
    },
    keys: () => [...values.keys()],
  }
  const adopt = (changes: Readonly<Record<string, string | null>>): void => {
    const changed = Object.entries(changes).filter(([key, value]) => {
      if ((values.get(key) ?? null) === value) return false
      if (value === null) values.delete(key)
      else values.set(key, value)
      return true
    })
    for (const [key] of changed) {
      for (const listener of changeListeners) listener(key)
    }
  }
  sync = async () => {
    const stored = await storage.fetch()
    const removed = [...values.keys()].filter((key) => !Object.hasOwn(stored, key))
    adopt({ ...Object.fromEntries(removed.map((key) => [key, null])), ...stored })
  }
  return adopt
}

/** The stored string for `key`, or `null` when nothing is stored. */
export const storedValue = (key: string): string | null => backing.get(key)

export const storeValue = (key: string, value: string): void => backing.set(key, value)

export const deleteStoredValue = (key: string): void => backing.delete(key)

/** Every stored key that starts with `prefix`. */
export const storedKeys = (prefix: string): string[] =>
  backing.keys().filter((key) => key.startsWith(prefix))

/**
 * A switch stored as `'1'` while on and absent while off. A storage failure reads as off and drops
 * the write, so callers keep their in-memory value for the session.
 */
export const storedFlag = (key: string) => {
  const get = (): boolean => {
    try {
      return storedValue(key) === '1'
    } catch {
      return false
    }
  }
  return {
    get,
    set(on: boolean): void {
      try {
        if (on) storeValue(key, '1')
        else deleteStoredValue(key)
      } catch {
        // Private browsing and the like.
      }
    },
    /** Run `listener` with the new value whenever it is switched in another context. */
    onChange: (listener: (on: boolean) => void): (() => void) =>
      onStoredValueChange((changed) => {
        if (changed === key) listener(get())
      }),
  }
}

/**
 * Keys that stay with one build. Moving settings between the userscript and the extension carries
 * every other Caelestis value across.
 */
export const LOCAL_KEY_PREFIX = 'caelestis.local.'

/**
 * Keys the extension keeps in browser sync storage (`storage.sync`), so they follow the painter's
 * browser account to their other devices. The userscript has no sync, and Safari's sync storage
 * stays on the device. They move between builds like any other portable value.
 *
 * Sync storage holds 102,400 bytes in all and 8,192 per item, counted as the key's length plus the
 * JSON of its value, and every synced feature shares that total. A feature that syncs keeps each
 * item under `SYNC_ITEM_BYTES` and stays inside its own share. A write over either
 * limit fails, and the browser never retries it. Limits per browser: mia-cx/Caelestis#1197.
 */
export const SYNC_KEY_PREFIX = 'caelestis.sync.'

/** The most one synced item may cost, as `syncItemBytes` counts it. */
export const SYNC_ITEM_BYTES = 8192

export const isSyncedKey = (key: string): boolean => key.startsWith(SYNC_KEY_PREFIX)

const utf8 = new TextEncoder()

/** What storing `value` under `key` costs in sync storage: the key, plus the value as JSON. */
export const syncItemBytes = (key: string, value: string): number =>
  utf8.encode(key).length + utf8.encode(JSON.stringify(value)).length

const isPortable = (key: string): boolean =>
  key.startsWith('caelestis') && !key.startsWith(LOCAL_KEY_PREFIX)

/** Every stored value that moves between builds: servers, tokens, settings and the rest. */
export const portableValues = (): Record<string, string> => {
  const values: Record<string, string> = {}
  for (const key of backing.keys().filter(isPortable)) {
    const value = backing.get(key)
    if (value !== null) values[key] = value
  }
  return values
}

/** Replace every value that moves between builds with `values`, deleting the ones it lacks. */
export const replacePortableValues = (values: Readonly<Record<string, string>>): void => {
  for (const key of backing.keys().filter(isPortable)) {
    if (!Object.hasOwn(values, key)) backing.delete(key)
  }
  for (const [key, value] of Object.entries(values)) {
    if (isPortable(key)) backing.set(key, value)
  }
}
