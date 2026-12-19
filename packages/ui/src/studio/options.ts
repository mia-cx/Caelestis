import * as m from '@caelestis/i18n/messages'

/**
 * The template studio's choices, in menu order, with the names and descriptions Ditherette web
 * gives them. The userscript turns the ids into a Ditherette recipe. Labels and descriptions read
 * the message catalog when shown, so a page rendered on a server takes each request's language.
 */

const option = <const Id extends string>(id: Id, label: () => string) => ({
  id,
  get label() {
    return label()
  },
})

// Spreading would read the getters once, at module load, so each helper writes out its own.
const described = <const Id extends string>(
  id: Id,
  label: () => string,
  description: () => string,
) => ({
  id,
  get label() {
    return label()
  },
  get description() {
    return description()
  },
})

export type ResizeId =
  | 'nearest'
  | 'bilinear'
  | 'trilinear'
  | 'bicubic'
  | 'bicubic-scale-aware'
  | 'lanczos2'
  | 'lanczos2-scale-aware'
  | 'lanczos3'
  | 'lanczos3-scale-aware'
  | 'area'

export const RESIZE_MODES = [
  option('nearest', m.studio_resize_nearest),
  option('bilinear', m.studio_resize_bilinear),
  option('trilinear', m.studio_resize_trilinear),
  option('bicubic', m.studio_resize_bicubic),
  option('bicubic-scale-aware', m.studio_resize_bicubic_aa),
  option('lanczos2', m.studio_resize_lanczos2),
  option('lanczos2-scale-aware', m.studio_resize_lanczos2_aa),
  option('lanczos3', m.studio_resize_lanczos3),
  option('lanczos3-scale-aware', m.studio_resize_lanczos3_aa),
  option('area', m.studio_resize_area),
] as const satisfies readonly { id: ResizeId; label: string }[]

import type { ResizeAnchor } from './ditherette.js'

/** Which part of the source stays pinned when the output's proportions differ; Area ignores it. */
export type { ResizeAnchor }

/** A square grid this many across and down. */
export const ANCHOR_COLUMNS = 3
/** Row-major, so arrow keys move by one across and `ANCHOR_COLUMNS` down. */
export const ANCHORS = [
  option('top-left', m.studio_anchor_top_left),
  option('top', m.studio_anchor_top),
  option('top-right', m.studio_anchor_top_right),
  option('left', m.studio_anchor_left),
  option('center', m.studio_anchor_center),
  option('right', m.studio_anchor_right),
  option('bottom-left', m.studio_anchor_bottom_left),
  option('bottom', m.studio_anchor_bottom),
  option('bottom-right', m.studio_anchor_bottom_right),
] as const satisfies readonly { id: ResizeAnchor; label: string }[]

export type AlphaMode = 'preserve' | 'premultiplied' | 'matte'

export const ALPHA_MODES = [
  option('preserve', m.studio_alpha_preserve),
  option('premultiplied', m.studio_alpha_premultiplied),
  option('matte', m.studio_alpha_matte),
] as const satisfies readonly { id: AlphaMode; label: string }[]

export type ColorSpaceId =
  | 'oklab'
  | 'srgb'
  | 'linear-rgb'
  | 'weighted-rgb'
  | 'weighted-rgb-601'
  | 'weighted-rgb-709'
  | 'oklch'
  | 'oklch-circular-hue'
  | 'oklch-euclidean'
  | 'cielab'
  | 'cielab-ciede2000'
  | 'cielch'
  | 'cielch-circular-hue'
  | 'cielch-euclidean'
  | 'ycbcr'

export const COLOR_SPACES = [
  described('oklab', m.studio_space_oklab, m.studio_space_oklab_description),
  described('srgb', m.studio_space_srgb, m.studio_space_srgb_description),
  described('linear-rgb', m.studio_space_linear_rgb, m.studio_space_linear_rgb_description),
  described('weighted-rgb', m.studio_space_weighted_rgb, m.studio_space_weighted_rgb_description),
  described(
    'weighted-rgb-601',
    m.studio_space_weighted_rgb_601,
    m.studio_space_weighted_rgb_601_description,
  ),
  described(
    'weighted-rgb-709',
    m.studio_space_weighted_rgb_709,
    m.studio_space_weighted_rgb_709_description,
  ),
  described('oklch', m.studio_space_oklch, m.studio_space_oklch_description),
  described(
    'oklch-circular-hue',
    m.studio_space_oklch_circular,
    m.studio_space_oklch_circular_description,
  ),
  described(
    'oklch-euclidean',
    m.studio_space_oklch_euclidean,
    m.studio_space_oklch_euclidean_description,
  ),
  described('cielab', m.studio_space_cielab, m.studio_space_cielab_description),
  described(
    'cielab-ciede2000',
    m.studio_space_ciede2000,
    m.studio_space_ciede2000_description,
  ),
  described('cielch', m.studio_space_cielch, m.studio_space_cielch_description),
  described(
    'cielch-circular-hue',
    m.studio_space_cielch_circular,
    m.studio_space_cielch_circular_description,
  ),
  described(
    'cielch-euclidean',
    m.studio_space_cielch_euclidean,
    m.studio_space_cielch_euclidean_description,
  ),
  described('ycbcr', m.studio_space_ycbcr, m.studio_space_ycbcr_description),
] as const satisfies readonly { id: ColorSpaceId; label: string; description: string }[]

export type DitherId =
  | 'none'
  | 'bayer-2'
  | 'bayer-4'
  | 'bayer-8'
  | 'bayer-16'
  | 'ordered-3x1'
  | 'ordered-4x1'
  | 'ordered-4x2'
  | 'ordered-5x3'
  | 'floyd-steinberg'
  | 'sierra'
  | 'sierra-lite'
  | 'atkinson'
  | 'jarvis-judice-ninke'
  | 'stucki'
  | 'burkes'
  | 'two-row-sierra'
  | 'fan'
  | 'shiau-fan'
  | 'shiau-fan-2'
  | 'simple-2d'
  | 'random'
  | 'blue-noise'
  | 'yliluoma-2'
  | 'yliluoma-4'
  | 'yliluoma-8'
  | 'yliluoma-16'

/** Ordered thresholds, error diffusion, noise, or Yliluoma's two-colour mixing. */
export type DitherFamily = 'none' | 'ordered' | 'error-diffusion' | 'noise' | 'mixing'

export interface DitherOption {
  readonly id: DitherId
  readonly label: string
  readonly family: DitherFamily
  readonly description: string
}

const dither = <const Id extends DitherId, const Family extends DitherFamily>(
  id: Id,
  family: Family,
  label: () => string,
  description: () => string,
) => ({
  id,
  family,
  get label() {
    return label()
  },
  get description() {
    return description()
  },
})

export const DITHER_ALGORITHMS = [
  dither('none', 'none', m.studio_dither_none, m.studio_dither_none_description),
  dither('bayer-2', 'ordered', m.studio_dither_bayer_2, m.studio_dither_bayer_2_description),
  dither('bayer-4', 'ordered', m.studio_dither_bayer_4, m.studio_dither_bayer_4_description),
  dither('bayer-8', 'ordered', m.studio_dither_bayer_8, m.studio_dither_bayer_8_description),
  dither('bayer-16', 'ordered', m.studio_dither_bayer_16, m.studio_dither_bayer_16_description),
  dither(
    'ordered-3x1',
    'ordered',
    m.studio_dither_ordered_3x1,
    m.studio_dither_ordered_3x1_description,
  ),
  dither(
    'ordered-4x1',
    'ordered',
    m.studio_dither_ordered_4x1,
    m.studio_dither_ordered_4x1_description,
  ),
  dither(
    'ordered-4x2',
    'ordered',
    m.studio_dither_ordered_4x2,
    m.studio_dither_ordered_4x2_description,
  ),
  dither(
    'ordered-5x3',
    'ordered',
    m.studio_dither_ordered_5x3,
    m.studio_dither_ordered_5x3_description,
  ),
  dither(
    'floyd-steinberg',
    'error-diffusion',
    m.studio_dither_floyd_steinberg,
    m.studio_dither_floyd_steinberg_description,
  ),
  dither('sierra', 'error-diffusion', m.studio_dither_sierra, m.studio_dither_sierra_description),
  dither(
    'sierra-lite',
    'error-diffusion',
    m.studio_dither_sierra_lite,
    m.studio_dither_sierra_lite_description,
  ),
  dither(
    'atkinson',
    'error-diffusion',
    m.studio_dither_atkinson,
    m.studio_dither_atkinson_description,
  ),
  dither(
    'jarvis-judice-ninke',
    'error-diffusion',
    m.studio_dither_jarvis,
    m.studio_dither_jarvis_description,
  ),
  dither('stucki', 'error-diffusion', m.studio_dither_stucki, m.studio_dither_stucki_description),
  dither('burkes', 'error-diffusion', m.studio_dither_burkes, m.studio_dither_burkes_description),
  dither(
    'two-row-sierra',
    'error-diffusion',
    m.studio_dither_two_row_sierra,
    m.studio_dither_two_row_sierra_description,
  ),
  dither('fan', 'error-diffusion', m.studio_dither_fan, m.studio_dither_fan_description),
  dither(
    'shiau-fan',
    'error-diffusion',
    m.studio_dither_shiau_fan,
    m.studio_dither_shiau_fan_description,
  ),
  dither(
    'shiau-fan-2',
    'error-diffusion',
    m.studio_dither_shiau_fan_2,
    m.studio_dither_shiau_fan_2_description,
  ),
  dither(
    'simple-2d',
    'error-diffusion',
    m.studio_dither_simple_2d,
    m.studio_dither_simple_2d_description,
  ),
  dither('random', 'noise', m.studio_dither_random, m.studio_dither_random_description),
  dither('blue-noise', 'noise', m.studio_dither_blue_noise, m.studio_dither_blue_noise_description),
  dither(
    'yliluoma-2',
    'mixing',
    m.studio_dither_yliluoma_2,
    m.studio_dither_yliluoma_2_description,
  ),
  dither(
    'yliluoma-4',
    'mixing',
    m.studio_dither_yliluoma_4,
    m.studio_dither_yliluoma_4_description,
  ),
  dither(
    'yliluoma-8',
    'mixing',
    m.studio_dither_yliluoma_8,
    m.studio_dither_yliluoma_8_description,
  ),
  dither(
    'yliluoma-16',
    'mixing',
    m.studio_dither_yliluoma_16,
    m.studio_dither_yliluoma_16_description,
  ),
] as const satisfies readonly DitherOption[]

export type DitherPlacement = 'everywhere' | 'adaptive'

export const PLACEMENT_MODES = [
  option('everywhere', m.studio_placement_everywhere),
  option('adaptive', m.studio_placement_adaptive),
] as const satisfies readonly { id: DitherPlacement; label: string }[]
