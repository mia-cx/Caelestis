import type { CaelestisElement, RailControlModel } from '@caelestis/ui/elements'
import { applyWplaceTheme } from './theme.js'

export type RailControl = CaelestisElement<'caelestis-rail-control'>

interface RailButtonOptions {
  readonly model: RailControlModel
  /** Runs when the button is clicked. */
  readonly activate: (event: MouseEvent) => void
  readonly id?: string
  /** The document the button lives in: an alliance editor's, or the page's. */
  readonly document?: Document
  /** Keep pointerdown from reaching an artboard underneath that captures the pointer. */
  readonly isolatePointerDown?: boolean
}

/**
 * How a rail control looks where it sits: a Caelestis rail button on the panel's rail, one of
 * Wplace's map buttons on the map, or a full-width row with its label in Wplace's profile menu.
 */
export type ButtonLook = 'rail' | 'map' | 'menu'

/**
 * The classes Wplace gives its own buttons in each look. On the host, Wplace's own stylesheet
 * draws them in whichever UI style and theme it has on, now and after Wplace changes them.
 */
const WPLACE_BUTTON: Readonly<Record<ButtonLook, readonly string[]>> = {
  rail: [],
  map: ['btn', 'btn-square', 'shadow-md'],
  menu: ['btn', 'w-full'],
}
const WPLACE_CLASSES = new Set(Object.values(WPLACE_BUTTON).flat())
/** Wplace draws a `.btn` pressed with this class, as it does one with `aria-pressed`. */
const WPLACE_PRESSED = 'btn-active'

const modelListeners = new Set<() => void>()

/** Run `listener` whenever a rail button shows another model, on the page or off it. */
export const onRailModelChange = (listener: () => void): void => {
  modelListeners.add(listener)
}

/** Show `model` on `button`; dressed as a Wplace button, it also shows Wplace's pressed look. */
export const setRailModel = (button: RailControl, model: RailControlModel): void => {
  button.model = model
  button.classList.toggle(WPLACE_PRESSED, button.plain && model.pressed === true)
  for (const listener of modelListeners) listener()
}

/** Dress a rail control in `look`; in the menu, `name` shows beside its icon. */
export const wearWplaceButton = (button: RailControl, look: ButtonLook, name = ''): void => {
  const plain = look !== 'rail'
  const caption = look === 'menu' ? name : ''
  if (button.plain === plain && button.caption === caption) return
  button.plain = plain
  button.caption = caption
  button.classList.toggle(WPLACE_PRESSED, plain && button.model.pressed === true)
  for (const name of WPLACE_CLASSES)
    button.classList.toggle(name, WPLACE_BUTTON[look].includes(name))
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
  button.caption = ''
  setRailModel(button, model)
  applyWplaceTheme(button)
  if (isolatePointerDown) button.addEventListener('pointerdown', (event) => event.stopPropagation())
  button.addEventListener('click', activate)
  return button
}
