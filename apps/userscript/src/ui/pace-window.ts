import {
  DEFAULT_PACE_WINDOW,
  PACE_WINDOWS,
  type PaceWindowKey,
} from '@caelestis/ui/progress-history'
import { warn } from '../debug.js'
import { storedValue, storeValue } from '../stored-values.js'

// A presentation preference, kept outside the catalog record like the display mode.
const STORAGE_KEY = 'caelestis.pace-window'

/** The window progress graphs pace over; missing or invalid preferences use the default. */
export const paceWindow = (): PaceWindowKey => {
  try {
    const stored = storedValue(STORAGE_KEY)
    return PACE_WINDOWS.find((window) => window.key === stored)?.key ?? DEFAULT_PACE_WINDOW
  } catch (error) {
    warn('could not read pace window preference', String(error))
    return DEFAULT_PACE_WINDOW
  }
}

/** Persist the pace window, reporting whether it was saved. */
export const setPaceWindow = (window: PaceWindowKey): boolean => {
  try {
    storeValue(STORAGE_KEY, window)
    return true
  } catch (error) {
    warn('could not save pace window preference', String(error))
    return false
  }
}
