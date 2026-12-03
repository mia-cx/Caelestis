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

/**
 * The homepage overlay's appearance, edited through the extension's own overlay menu. It reads
 * the menu's intents the way the userscript does (apps/userscript/src/ui/appearance.ts) and keeps
 * the values in memory. No account is signed in, so Owned stays unavailable, and there is no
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

const PALETTE = WPLACE_PALETTE.filter((colour) => colour.index !== TRANSPARENT_INDEX)

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export class OverlayAppearance {
  values = $state<Appearance>(START)
  readonly #style = new Tween<PixelStyle>(pixelStyle(START), {
    duration: STYLE_MS,
    easing: cubicOut,
  })

  /** What the canvas draws: the values, with a preset's morph in flight. */
  get shown(): Appearance {
    return { ...this.values, ...this.#style.current }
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
