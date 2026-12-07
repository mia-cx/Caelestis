import type { CaelestisElement, RailControlModel } from '@caelestis/ui/elements'
import { applyWplaceTheme } from './theme.js'

export type RailControl = CaelestisElement<'caelestis-rail-control'>

interface RailButtonOptions {
  readonly model: RailControlModel
  /** Runs when the button is clicked. */
  readonly activate: () => void
  readonly id?: string
  /** The document the button lives in: an alliance editor's, or the page's. */
  readonly document?: Document
  /** Keep pointerdown from reaching an artboard underneath that captures the pointer. */
  readonly isolatePointerDown?: boolean
}

/**
 * The classes Wplace gives its map buttons. On the host, Wplace's own stylesheet draws them in
 * whichever UI style and theme it has on, now and after Wplace changes them.
 */
const WPLACE_BUTTON = ['btn', 'btn-square', 'shadow-md'] as const
/** Wplace draws a `.btn` pressed with this class, as it does one with `aria-pressed`. */
const WPLACE_PRESSED = 'btn-active'

/** Show `model` on `button`; dressed as a Wplace button, it also shows Wplace's pressed look. */
export const setRailModel = (button: RailControl, model: RailControlModel): void => {
  button.model = model
  button.classList.toggle(WPLACE_PRESSED, button.plain && model.pressed === true)
}

/**
 * Dress a rail control as one of Wplace's map buttons, for a spot on the map, or as a Caelestis
 * rail button, for the panel's rail.
 */
export const wearWplaceButton = (button: RailControl, on: boolean): void => {
  if (button.plain === on) return
  button.plain = on
  button.classList.toggle(WPLACE_PRESSED, on && button.model.pressed === true)
  for (const name of WPLACE_BUTTON) button.classList.toggle(name, on)
}

/** One Wplace-themed rail button: the model it shows and what pressing it does. */
export const mountRailButton = ({
  model,
  activate,
  id,
  document: owner = document,
  isolatePointerDown = false,
}: RailButtonOptions): RailControl => {
  const button = owner.createElement('caelestis-rail-control')
  if (id !== undefined) button.id = id
  button.plain = false
  setRailModel(button, model)
  applyWplaceTheme(button)
  if (isolatePointerDown) button.addEventListener('pointerdown', (event) => event.stopPropagation())
  button.addEventListener('click', activate)
  return button
}
