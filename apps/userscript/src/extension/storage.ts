import { isSyncedKey } from '../stored-values.js'

/**
 * The slice of `chrome.storage` the extension's bridge and popup use, as plain strings: the only
 * values Caelestis stores.
 *
 * Keys under `SYNC_KEY_PREFIX` live in `chrome.storage.sync`, which follows the painter's browser
 * account to their other devices in Chrome, Edge and Firefox, and stays on the device in Safari.
 * Everything else lives in `chrome.storage.local`. Callers never choose: the key does.
 */

interface StorageChange {
  readonly newValue?: unknown
}

interface StorageArea {
  get(keys: null): Promise<Record<string, unknown>>
  set(items: Record<string, string>): Promise<void>
  remove(key: string): Promise<void>
}

declare const chrome: {
  readonly storage: {
    readonly local: StorageArea
    readonly sync: StorageArea
    readonly onChanged: {
      addListener(listener: (changes: Record<string, StorageChange>, area: string) => void): void
    }
  }
}

const areaFor = (key: string): StorageArea =>
  isSyncedKey(key) ? chrome.storage.sync : chrome.storage.local

/** The strings in `stored` whose keys `belongs` to its area; a stray key in the other is ignored. */
const stringsIn = (
  stored: Record<string, unknown>,
  belongs: (key: string) => boolean,
): Record<string, string> => {
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(stored)) {
    if (typeof value === 'string' && belongs(key)) values[key] = value
  }
  return values
}

export const loadStoredStrings = async (): Promise<Record<string, string>> => {
  const [local, sync] = await Promise.all([
    chrome.storage.local.get(null),
    chrome.storage.sync.get(null),
  ])
  return {
    ...stringsIn(local, (key) => !isSyncedKey(key)),
    ...stringsIn(sync, isSyncedKey),
  }
}

/** Store `value` under `key`, or delete it for `null`. */
export const writeStoredString = async (key: string, value: string | null): Promise<void> => {
  const area = areaFor(key)
  await (value === null ? area.remove(key) : area.set({ [key]: value }))
}

/**
 * Run `listener` with every change to stored strings, from any context or, for synced keys,
 * another device; `null` for a delete.
 */
export const onStoredStringsChange = (
  listener: (changes: Record<string, string | null>) => void,
): void => {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' && area !== 'sync') return
    const strings: Record<string, string | null> = {}
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (isSyncedKey(key) !== (area === 'sync')) continue
      strings[key] = typeof newValue === 'string' ? newValue : null
    }
    if (Object.keys(strings).length > 0) listener(strings)
  })
}
