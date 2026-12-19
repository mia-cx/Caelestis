import * as m from '@caelestis/i18n/messages'
import type { EffectLayer } from './effects/layers.js'
import type {
  AlphaMode,
  ColorSpaceId,
  DitherId,
  DitherPlacement,
  ResizeAnchor,
  ResizeId,
} from './options.js'
import type { Samples, ScopeStage } from './scopes/scopes.js'

const studioWindow = <const Id extends string, const Edge extends 'start' | 'end'>(
  id: Id,
  edge: Edge,
  title: () => string,
) => ({
  id,
  edge,
  get title() {
    return title()
  },
})

/** The studio's panels, in Panels-menu order, with the edge each opens at. */
export const STUDIO_WINDOWS = [
  studioWindow('dimensions', 'start', m.studio_window_size),
  studioWindow('dither', 'start', m.studio_window_dither),
  studioWindow('palette', 'start', m.studio_window_palette),
  studioWindow('colour', 'start', m.studio_window_colour),
  studioWindow('effects', 'end', m.studio_window_effects),
  studioWindow('scopes', 'end', m.studio_window_scopes),
] as const

export type StudioWindowId = (typeof STUDIO_WINDOWS)[number]['id']

/**
 * Part of a frame: panels stacked as tabs, one shown at a time, or parts split side by side
 * (`row`) or one above another (`column`).
 */
export type StudioNode =
  | {
      readonly kind: 'tabs'
      readonly panels: readonly StudioWindowId[]
      readonly active: StudioWindowId
      readonly collapsed: boolean
    }
  | {
      readonly kind: 'split'
      readonly axis: 'row' | 'column'
      readonly children: readonly StudioNode[]
    }

/** Where a window sits: `x`, `y` in viewport pixels, measured from the edge it is nearer to. */
export interface StudioPlace {
  readonly edge: 'start' | 'end'
  readonly x: number
  readonly y: number
}

/** One connected window of panels, floating over the map. Later ones draw on top. */
export interface StudioFrame {
  readonly place: StudioPlace
  readonly root: StudioNode
}

/** Saved per browser. A panel in no frame is closed. */
export interface StudioLayout {
  readonly frames: readonly StudioFrame[]
}

export type StudioPaletteScope = 'all' | 'free' | 'premium' | 'owned'

/** Ditherette web's dither settings. */
export interface StudioDither {
  readonly algorithm: DitherId
  /** Percent; 0 turns dithering off. Yliluoma has no strength. */
  readonly strength: number
  readonly placement: DitherPlacement
  /** Side of the square area Adaptive samples, in output pixels. */
  readonly placementSampleSize: number
  /** Highest local sharpness, in percent, that Adaptive still treats as smooth. */
  readonly placementContrastThreshold: number
  readonly serpentine: boolean
  readonly seed: number
  /** Perturb and diffuse error in the matching space rather than in sRGB bytes. */
  readonly useColorSpace: boolean
}

/** One drawable Wplace colour, whether the template may use it, and how much the result does. */
export interface StudioColour {
  readonly index: number
  readonly name: string
  readonly hex: string
  readonly kind: 'free' | 'premium'
  readonly selected: boolean
  /** Pixels of this colour in the current result. */
  readonly pixels: number
}

export interface StudioRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * The template studio: Ditherette web's controls in floating windows over the live map, which
 * draws the result as an unsaved draft. Every value stays editable until Save or Cancel.
 */
export interface TemplateStudioModel {
  /** Saving creates a new template, or a new version of the named template. */
  readonly target:
    | { readonly kind: 'create'; readonly destination: string }
    | { readonly kind: 'replace'; readonly template: string }
  readonly name: string
  /** The decoded image's name and size. Null until one loads. */
  readonly source: {
    readonly name: string
    readonly width: number
    readonly height: number
  } | null
  readonly loadingSource: boolean
  /** The part of the source the template uses, in source pixels. */
  readonly crop: StudioRect
  /**
   * Crop mode: the crop being drawn on the map, applied only on Apply, and the box around the
   * source's opaque pixels, which Trim crops to (null when nothing is transparent at the edges).
   */
  readonly cropping: { readonly draft: StudioRect; readonly content: StudioRect | null } | null
  readonly output: {
    readonly width: number
    readonly height: number
    /** Output size over crop size, on the crop's longer side. */
    readonly scale: number
    /** Typing one side changes the other with it, keeping the output's proportions. */
    readonly keepProportions: boolean
    /** Width and height scale the cropped image unequally. */
    readonly stretched: boolean
    readonly resize: ResizeId
    readonly anchor: ResizeAnchor
  }
  /** Top-left corner on the canvas. */
  readonly origin: { readonly x: number; readonly y: number }
  readonly palette: {
    /** The preset the chosen colours match, if any. Owned is unavailable until the account loads. */
    readonly scope: StudioPaletteScope | null
    readonly ownedKnown: boolean
    readonly colours: readonly StudioColour[]
  }
  readonly alpha: {
    readonly mode: AlphaMode
    /** Alpha below this becomes transparent, from 0 to 255. */
    readonly threshold: number
    /** The palette index transparency blends onto in matte mode. */
    readonly matte: number
  }
  readonly colorSpace: ColorSpaceId
  readonly dither: StudioDither
  /** The effect pipeline, run on the cropped source before resizing, in order. */
  readonly effects: readonly EffectLayer[]
  /** The palette-fit layer whose curves are being analysed for editing. */
  readonly analysingFit: string | null
  /** Samples of the stages the Scopes window shows; none while it is closed. */
  readonly scopes: {
    /** One or two, in pipeline order. */
    readonly stages: readonly ScopeStage[]
    readonly samples: Partial<Record<ScopeStage, Samples>>
    /** Settings changed since the samples were taken. */
    readonly pending: boolean
  }
  /** Where the last result was processed. Null until one has been. */
  readonly engine: 'gpu' | 'cpu' | null
  readonly processing:
    | { readonly state: 'idle' }
    | { readonly state: 'working'; readonly progress: number | null }
    | { readonly state: 'ready'; readonly pixels: number; readonly colours: number }
    | { readonly state: 'failed'; readonly message: string }
  /** Whether there are edits to step back or forward through. A new image starts a fresh history. */
  readonly history: { readonly undo: boolean; readonly redo: boolean }
  /** Saving. Every control waits for it. */
  readonly pending: boolean
  readonly message?: string
  readonly layout: StudioLayout
  /** How opaque the draft draws on the map, as a share. It always draws in full pixels. */
  readonly previewOpacity: number
}

export type TemplateStudioIntent =
  | { readonly type: 'name'; readonly name: string }
  | { readonly type: 'file'; readonly file: File }
  | { readonly type: 'paste' }
  | { readonly type: 'url'; readonly url: string }
  /** Enter crop mode, or leave it discarding the crop being drawn. */
  | { readonly type: 'crop-mode'; readonly on: boolean }
  | { readonly type: 'crop-draft'; readonly crop: StudioRect }
  /** Use the crop being drawn, and leave crop mode. */
  | { readonly type: 'crop-apply' }
  | { readonly type: 'scale'; readonly scale: number }
  /** Scale both sides as the longer one is, undoing a stretch. */
  | { readonly type: 'reset-aspect' }
  /** One side in output pixels; the other follows it while proportions are kept. */
  | { readonly type: 'size'; readonly side: 'width' | 'height'; readonly pixels: number }
  | { readonly type: 'keep-proportions'; readonly on: boolean }
  | { readonly type: 'resize'; readonly resize: ResizeId }
  | { readonly type: 'anchor'; readonly anchor: ResizeAnchor }
  | { readonly type: 'scope'; readonly scope: StudioPaletteScope }
  | { readonly type: 'colour'; readonly index: number; readonly selected: boolean }
  | { readonly type: 'alpha'; readonly alpha: Partial<TemplateStudioModel['alpha']> }
  | { readonly type: 'color-space'; readonly colorSpace: ColorSpaceId }
  | { readonly type: 'dither'; readonly dither: Partial<StudioDither> }
  | { readonly type: 'effects'; readonly effects: readonly EffectLayer[] }
  /** Resolve a palette-fit layer's curves into its step, so they can be edited. */
  | { readonly type: 'analyse-fit'; readonly layer: string }
  | { readonly type: 'scope-stages'; readonly stages: readonly ScopeStage[] }
  /**
   * The Scopes panel came on or off screen, in front of its window's tabs or as the phone sheet.
   * The host samples while it is on.
   */
  | { readonly type: 'scopes-shown'; readonly shown: boolean }
  | { readonly type: 'origin'; readonly x: number; readonly y: number }
  | { readonly type: 'centre' }
  | { readonly type: 'layout'; readonly layout: StudioLayout }
  | { readonly type: 'preview-opacity'; readonly opacity: number }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' }
  | { readonly type: 'save' }
  | { readonly type: 'cancel' }
