import {
  currentShortcutPlatform,
  keyBindingFromStroke,
  keyBindingReleasedBy,
  resolveShortcutBindings,
  SHORTCUTS,
  type ShortcutId,
  shortcutForStroke,
  typingInTextField,
} from '@caelestis/shared'
import type { StudioScene } from '../studio/scene.svelte.js'
import type { OverlayAppearance } from './appearance.svelte.js'

/**
 * The extension's keyboard shortcuts on the homepage: its default chords from the shared table,
 * matched as the userscript matches them (apps/userscript/src/shortcuts.ts), for the actions the
 * demo can honour. Undo and redo step through the template studio while its slide shows; the rest
 * act on the overlay's appearance. Actions with nothing here to act on, like the paint drawer,
 * claims, or the panel, are left to the page.
 */

export interface DemoShortcutTargets {
  readonly appearance: OverlayAppearance
  /** The template studio's scene while its slide shows. Undo and redo step through it. */
  readonly studio?: StudioScene | undefined
}

/** Runs an action. Returns whether it acted, so the caller can claim the key. */
type Action = (targets: DemoShortcutTargets, id: ShortcutId) => boolean

const BINDINGS = resolveShortcutBindings()

/** Fields with text to edit, which keep the browser's own undo. */
const EDITABLE_TEXT =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="range"], [type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="color"], [type="file"])'
const editingText = (event: Event): boolean =>
  event.composedPath().some((target) => target instanceof Element && target.matches(EDITABLE_TEXT))

const toggleOutline: Action = ({ appearance }) => {
  const value = !appearance.values.templateMarker.outline
  appearance.handle({ type: 'set-marker', kind: 'template', key: 'outline', value })
  return true
}

const toggleMarkers: Action = ({ appearance }) => {
  appearance.handle({
    type: 'set-boolean',
    key: 'markMismatch',
    value: !appearance.values.markMismatch,
  })
  return true
}

const setOpacity: Action = ({ appearance }, id) => {
  const value = SHORTCUTS[id].opacity
  if (value === undefined) return false
  appearance.handle({ type: 'commit-marker', kind: 'template', key: 'opacity', value })
  return true
}

/** The studio takes undo and redo while it shows, as in the userscript; nothing else here has any. */
const history =
  (direction: 'undo' | 'redo'): Action =>
  ({ studio }) => {
    if (studio === undefined) return false
    studio[direction]()
    return true
  }

const ACTIONS: Partial<Record<ShortcutId, Action>> = {
  'peek-overlays': ({ appearance }) => {
    appearance.peeking = true
    return true
  },
  'undo-paint': history('undo'),
  'redo-paint': history('redo'),
  'toggle-rings': toggleOutline,
  'toggle-visibility': ({ appearance }) => {
    appearance.visible = !appearance.visible
    return true
  },
  'toggle-markers': toggleMarkers,
  'set-opacity-20': setOpacity,
  'set-opacity-40': setOpacity,
  'set-opacity-60': setOpacity,
  'set-opacity-80': setOpacity,
  'set-opacity-100': setOpacity,
}

/**
 * Run the Caelestis shortcut a `keydown` or `keyup` is, if the demo honours it. Returns whether it
 * handled the event, so the caller can `preventDefault`. Keys typed into a field, here or in the
 * extension's shadow DOM, are never shortcuts, except undo and redo outside editable text. A `keyup` only ends a held peek; a host also
 * ends it on blur by setting `appearance.peeking` to false.
 */
export function handleDemoShortcut(event: KeyboardEvent, targets: DemoShortcutTargets): boolean {
  const { appearance } = targets
  if (event.type === 'keyup') {
    if (!appearance.peeking) return false
    if (!BINDINGS['peek-overlays'].some((binding) => keyBindingReleasedBy(binding, event)))
      return false
    appearance.peeking = false
    return true
  }
  const pressed = keyBindingFromStroke(event, currentShortcutPlatform())
  if (pressed === null) return false
  const id = shortcutForStroke(BINDINGS, pressed, event.repeat)
  if (id === null) return false
  // Fields keep their keys, but only editable text has an undo of its own: on a slider or a
  // list, undo and redo still step through the studio.
  const steps = id === 'undo-paint' || id === 'redo-paint'
  if (steps ? editingText(event) : typingInTextField(event)) return false
  return ACTIONS[id]?.(targets, id) ?? false
}
