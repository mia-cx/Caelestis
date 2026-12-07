import { TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import {
  type Appearance,
  appearancePresets,
  appearanceSliders,
  type ColourPresetId,
  DEFAULT_APPEARANCE,
  hiddenForPreset,
  type MarkerStyle,
  markerField,
  markerReset,
  markerSetting,
  PIXEL_STYLE_PRESETS,
  type PixelStyle,
  type PixelStylePresetId,
  withMarkerUnit,
  withPixelStylePreset,
  withSetting,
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

/** Screen pixels per art pixel the menu converts lengths at: the sky's usual zoom. */
const DEMO_SCREEN_PER_ART = 24

/** How long a pixel style preset takes to morph into the next. */
const STYLE_MS = 240
const pixelStyle = ({
  templateMarker: { size, outerRounding, offsetX, offsetY, rotation, opacity },
}: Appearance): PixelStyle => ({ size, outerRounding, offsetX, offsetY, rotation, opacity })

/** `appearance` with its template marker swapped for what `preset` makes of it. */
const withPreset = (
  appearance: Appearance,
  preset: (typeof PIXEL_STYLE_PRESETS)[number] | undefined,
): Appearance =>
  preset
    ? { ...appearance, templateMarker: withPixelStylePreset(appearance.templateMarker, preset) }
    : appearance

/** The extension's defaults in its Small pixel style, with mismatch markers on for the story. */
const START: Appearance = {
  ...withPreset(DEFAULT_APPEARANCE, PIXEL_STYLE_PRESETS[0]),
  markMismatch: true,
}

// Versioned: a look saved with the first marker style model measured lengths in fractions, which
// read field by field as pixels would draw it wrong.
const savedLook = setting('appearance-v2', START)
const savedVisible = setting('overlay-visible', true)

const PALETTE = WPLACE_PALETTE.filter((colour) => colour.index !== TRANSPARENT_INDEX)

/** A hidden overlay draws nothing over the canvas: no stamps, outline or markers. */
const hidden = (appearance: Appearance): Appearance => ({
  ...appearance,
  templateMarker: { ...appearance.templateMarker, opacity: 0, outline: false },
  markMismatch: false,
})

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

  /** The visitor's own look while `showOver` shows another; what is saved meanwhile. */
  #own: Appearance | undefined

  /**
   * Show the pixel style preset `id` and `patch` over the visitor's own look until `restore`, as
   * the studio shows its draft. Changes meanwhile apply to both, and only the visitor's is saved,
   * so a reload or a shortcut there never keeps the studio's look.
   */
  showOver(id: PixelStylePresetId, style: Partial<MarkerStyle>) {
    const preset = PIXEL_STYLE_PRESETS.find((candidate) => candidate.id === id)
    this.#own ??= this.values
    const shown = withPreset(this.values, preset)
    this.#show({ ...shown, templateMarker: { ...shown.templateMarker, ...style } })
  }

  /** Bring back the visitor's own look, with whatever they changed since `showOver`. */
  restore() {
    const own = this.#own
    if (!own) return
    this.#own = undefined
    this.#show(own)
  }

  #show(values: Appearance) {
    this.values = values
    this.#style.set(pixelStyle(values), { duration: reducedMotion() ? 0 : STYLE_MS })
  }

  /** What the canvas draws: the values, with a preset's morph in flight, or nothing when hidden. */
  get shown(): Appearance {
    const tweened = this.#style.current
    const shown = {
      ...this.values,
      templateMarker: {
        ...this.values.templateMarker,
        ...tweened,
        width: tweened.size,
        height: tweened.size,
      },
    }
    return this.visible && !this.peeking ? shown : hidden(shown)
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
        defaults: DEFAULT_APPEARANCE,
        sliders: appearanceSliders(values, DEFAULT_APPEARANCE, DEMO_SCREEN_PER_ART),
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
        showOverflow: false,
        paintOpen: false,
      },
    }
  }

  #set(update: (appearance: Appearance) => Appearance, morph = false) {
    this.values = update(this.values)
    if (this.#own) this.#own = update(this.#own)
    savedLook.set(this.#own ?? this.values)
    this.#style.set(pixelStyle(this.values), { duration: morph && !reducedMotion() ? STYLE_MS : 0 })
  }

  /** Apply one of the menu's appearance intents. */
  handle(intent: AppearanceEditorIntent) {
    switch (intent.type) {
      case 'preview-marker':
      case 'commit-marker':
      case 'set-marker': {
        const changed = markerSetting(intent.kind, intent.key)
        const { value } = intent
        return this.#set((appearance) => withSetting(appearance, changed, value))
      }
      case 'preview-number':
      case 'commit-number':
      case 'set-boolean':
      case 'set-colour':
      case 'preview-colour':
      case 'commit-colour': {
        const { key, value } = intent
        return this.#set((appearance) => withSetting(appearance, key, value))
      }
      case 'set-marker-unit': {
        const field = markerField(intent.kind)
        const { key, value } = intent
        return this.#set((appearance) => ({
          ...appearance,
          [field]: withMarkerUnit(appearance[field], key, value, DEMO_SCREEN_PER_ART),
        }))
      }
      case 'reset-marker': {
        const patch = markerReset(intent.kind, intent.style, intent.on)
        return this.#set((appearance) => ({ ...appearance, ...patch }))
      }
      case 'pixel-preset': {
        const preset = PIXEL_STYLE_PRESETS.find(({ id }) => id === intent.id)
        return preset && this.#set((appearance) => withPreset(appearance, preset), true)
      }
      case 'colour-preset': {
        const hiddenColours = hiddenForPreset(intent.id as ColourPresetId, null)
        return this.#set((appearance) => ({ ...appearance, hiddenColours }))
      }
      case 'toggle-colour': {
        const { index, visible } = intent
        return this.#set((appearance) => {
          const others = appearance.hiddenColours.filter((one) => one !== index)
          return { ...appearance, hiddenColours: visible ? others : [...others, index] }
        })
      }
    }
  }
}
