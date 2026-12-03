import { TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import {
  type Appearance,
  appearancePresets,
  appearanceSliders,
  type ColourPresetId,
  DEFAULT_APPEARANCE,
  hiddenForPreset,
  PIXEL_STYLE_PRESETS,
  type PixelStyle,
  pixelStylePresetPatch,
} from '@caelestis/ui/appearance'
import type { AppearanceEditorIntent, OverlayControlsModel } from '@caelestis/ui/elements'
import { cubicOut } from 'svelte/easing'
import { Tween } from 'svelte/motion'
import { setting } from '../setting.js'

/**
 * The homepage overlay's appearance, edited through the extension's own overlay menu. It reads
 * the menu's intents the way the userscript does (apps/userscript/src/ui/appearance.ts) and keeps
 * the values, and whether the overlay shows, in localStorage, so they survive a reload. No account is signed in, so Owned stays unavailable, and there is no
 * paint drawer, so the highlight-selected-colour button is left out.
 */

/** How long a pixel style preset takes to morph into the next. */
const STYLE_MS = 240
const pixelStyle = ({
  size,
  radius,
  translateX,
  translateY,
  rotation,
  opacity,
}: Appearance): PixelStyle => ({
  size,
  radius,
  translateX,
  translateY,
  rotation,
  opacity,
})

/** The extension's defaults in its Small pixel style, with mismatch markers on for the story. */
const START: Appearance = {
  ...DEFAULT_APPEARANCE,
  ...(PIXEL_STYLE_PRESETS[0] ? pixelStylePresetPatch(PIXEL_STYLE_PRESETS[0]) : {}),
  markMismatch: true,
}

const savedLook = setting('appearance', START)
const savedVisible = setting('overlay-visible', true)

const PALETTE = WPLACE_PALETTE.filter((colour) => colour.index !== TRANSPARENT_INDEX)

/** A hidden overlay draws nothing over the canvas: no stamps, outline or markers. */
const HIDDEN: Partial<Appearance> = { opacity: 0, contrastOutline: false, markMismatch: false }

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export class OverlayAppearance {
  values = $state<Appearance>(savedLook.get())
  #visible = $state(savedVisible.get())
  /** Held peek: the canvas shows bare while the key is down. A host releases it on blur. */
  peeking = $state(false)
  readonly #style = new Tween<PixelStyle>(pixelStyle(this.values), {
    duration: STYLE_MS,
    easing: cubicOut,
  })

  /** The template's visibility switch. */
  get visible(): boolean {
    return this.#visible
  }
  set visible(visible: boolean) {
    this.#visible = visible
    savedVisible.set(visible)
  }

  /**
   * Save `look` as the visitor's own without showing it: the studio shows its own look meanwhile,
   * and a reload there comes back to theirs. Any change after this is saved as usual.
   */
  saveOnly(look: Appearance) {
    savedLook.set(look)
  }

  /** What the canvas draws: the values, with a preset's morph in flight, or nothing when hidden. */
  get shown(): Appearance {
    const shown = { ...this.values, ...this.#style.current }
    return this.visible && !this.peeking ? shown : { ...shown, ...HIDDEN }
  }

  /** The extension's overlay menu for these values. */
  get menu(): OverlayControlsModel {
    const { values } = this
    const hidden = new Set(values.hiddenColours)
    return {
      name: 'Caelestis moon',
      failures: [],
      appearance: {
        variant: 'overlay',
        values,
        sliders: appearanceSliders(values, DEFAULT_APPEARANCE),
        ...appearancePresets(values, null),
        palette: PALETTE.map(({ index, name, hex, kind }) => ({
          index,
          name,
          hex,
          kind,
          visible: !hidden.has(index),
        })),
        onlySelectedColour: false,
        showOnlySelectedColour: false,
        paintOpen: false,
      },
    }
  }

  #set(patch: Partial<Appearance>, morph = false) {
    this.values = { ...this.values, ...patch }
    savedLook.set(this.values)
    this.#style.set(pixelStyle(this.values), { duration: morph && !reducedMotion() ? STYLE_MS : 0 })
  }

  /** Apply one of the menu's appearance intents. */
  handle(intent: AppearanceEditorIntent) {
    switch (intent.type) {
      case 'preview-number':
      case 'commit-number':
        return this.#set({ [intent.key]: intent.value })
      case 'set-boolean':
        return this.#set({ [intent.key]: intent.value })
      case 'set-colour':
      case 'preview-colour':
      case 'commit-colour':
        return this.#set({ [intent.key]: intent.value })
      case 'pixel-preset': {
        const preset = PIXEL_STYLE_PRESETS.find(({ id }) => id === intent.id)
        return preset && this.#set(pixelStylePresetPatch(preset), true)
      }
      case 'colour-preset':
        return this.#set({ hiddenColours: hiddenForPreset(intent.id as ColourPresetId, null) })
      case 'toggle-colour': {
        const others = this.values.hiddenColours.filter((index) => index !== intent.index)
        return this.#set({ hiddenColours: intent.visible ? others : [...others, intent.index] })
      }
    }
  }
}
