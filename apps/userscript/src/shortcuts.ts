import {
  currentShortcutPlatform,
  keyBindingFromStroke,
  resolveShortcutBindings,
  type ShortcutBindings,
  type ShortcutId,
  type ShortcutOverrides,
  type ShortcutPlatform,
  shortcutForStroke,
  shortcutLabel,
  typingInTextField,
} from '@caelestis/shared'
import { getState } from './settings.js'

let resolvedFor: ShortcutOverrides | undefined
let resolved: ShortcutBindings = resolveShortcutBindings()

/** The chords in force right now: the user's overrides over the defaults. */
export const activeShortcutBindings = (): ShortcutBindings => {
  const overrides = getState().shortcutOverrides
  if (overrides !== resolvedFor) {
    resolvedFor = overrides
    resolved = resolveShortcutBindings(overrides)
  }
  return resolved
}

/**
 * The key hint a tooltip appends to an action's name: ` (C)`, or nothing once the action has no
 * key, so a rebound control never advertises a chord that does nothing.
 */
export const shortcutHint = (
  id: ShortcutId,
  platform: ShortcutPlatform = currentShortcutPlatform(),
): string => {
  const label = shortcutLabel(activeShortcutBindings()[id], platform)
  return label === '' ? '' : ` (${label})`
}

/** Resolve a non-typing keydown to one of Caelestis's deliberately few shortcuts. */
export const shortcutFor = (
  event: KeyboardEvent,
  platform: ShortcutPlatform,
): ShortcutId | null => {
  if (typingInTextField(event)) return null
  const pressed = keyBindingFromStroke(event, platform)
  if (pressed === null) return null
  return shortcutForStroke(activeShortcutBindings(), pressed, event.repeat === true)
}
