import { isRecord } from '@caelestis/shared'
import type { FeatureId } from './features.js'
import { notifyListeners } from './listeners.js'
import { onStoredValueChange, storedValue, storeValue } from './stored-values.js'

/**
 * Whether each Caelestis feature runs at all, which the painter sets on Settings' Features page.
 *
 * Kept apart from the registry in `features.ts`, which imports every feature it starts: the code
 * that asks whether a feature is on (the layout, the shortcut map, the renderers) imports only
 * this.
 */

const STORAGE_KEY = 'caelestis.features'

/** The switch each feature starts with, and which ids are features at all. */
let defaults: ReadonlyMap<FeatureId, boolean> = new Map()
/** When each feature that ends for good does, in Unix milliseconds. */
let ends: ReadonlyMap<FeatureId, number> = new Map()
let switches: ReadonlyMap<FeatureId, boolean> = new Map()
const listeners = new Set<() => void>()

/**
 * The switches stored in `raw`. A feature that isn't stored, or is stored as anything but a
 * boolean, takes its default; a stored id that is no feature (one since removed) is dropped.
 */
export const parseFeatureSwitches = (
  raw: string | null,
  features: ReadonlyMap<FeatureId, boolean>,
): Map<FeatureId, boolean> => {
  let stored: unknown = null
  try {
    stored = raw === null ? null : JSON.parse(raw)
  } catch {
    // Unreadable: every feature takes its default.
  }
  const record = isRecord(stored) ? stored : {}
  return new Map(
    [...features].map(([id, on]) => {
      const value = record[id]
      return [id, typeof value === 'boolean' ? value : on]
    }),
  )
}

const read = (): Map<FeatureId, boolean> => {
  try {
    return parseFeatureSwitches(storedValue(STORAGE_KEY), defaults)
  } catch {
    return new Map(defaults)
  }
}

const adopt = (next: ReadonlyMap<FeatureId, boolean>): void => {
  if ([...next].every(([id, on]) => switches.get(id) === on)) return
  switches = next
  notifyListeners(listeners, 'feature switch listener failed')
}

/** A sleeping computer holds timers back, so the clock is read this often instead of once. */
const END_CHECK_MS = 60_000

/** Tell the listeners when the next feature ends. */
const watchEnds = (): void => {
  const now = Date.now()
  const next = Math.min(...[...ends.values()].filter((end) => end > now))
  if (next === Number.POSITIVE_INFINITY) return
  setTimeout(
    () => {
      if (Date.now() >= next) notifyListeners(listeners, 'feature switch listener failed')
      watchEnds()
    },
    Math.min(next - now, END_CHECK_MS),
  )
}

/**
 * Read the stored switches for the features `features` declares, and follow changes another tab
 * makes. A feature in `until` ends at its moment, also in a tab left open. Runs once, before any
 * feature starts.
 */
export const loadFeatureSwitches = (
  features: ReadonlyMap<FeatureId, boolean>,
  until: ReadonlyMap<FeatureId, number> = new Map(),
): void => {
  defaults = features
  ends = until
  watchEnds()
  switches = read()
  onStoredValueChange((key) => {
    if (key === STORAGE_KEY) adopt(read())
  })
}

/** Whether `id` has ended for good. */
export const featureOver = (id: FeatureId): boolean => {
  const end = ends.get(id)
  return end !== undefined && Date.now() >= end
}

/**
 * Whether the painter has `id` switched on and it hasn't ended. Every feature is on until the
 * switches load.
 */
export const featureOn = (id: FeatureId): boolean => (switches.get(id) ?? true) && !featureOver(id)

/** Switch `id` on or off here and in every other tab. */
export const setFeatureOn = (id: FeatureId, on: boolean): void => {
  const next = new Map(switches).set(id, on)
  try {
    // Only the ones that differ from their default, so a new default reaches everyone else.
    storeValue(
      STORAGE_KEY,
      JSON.stringify(
        Object.fromEntries([...next].filter(([each, value]) => value !== defaults.get(each))),
      ),
    )
  } catch {
    // Kept for this session.
  }
  adopt(next)
}

/** Run `listener` after any feature switches on or off. Returns how to stop. */
export const onFeatureChange = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
