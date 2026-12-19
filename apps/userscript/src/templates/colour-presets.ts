import {
  COLOUR_PRESETS,
  type ColourPresetId,
  activeColourPreset as sharedActivePreset,
  hiddenForPreset as sharedHiddenForPreset,
  presetColours as sharedPresetColours,
} from '@caelestis/ui/elements'
import { ownedColours } from '../wplace-account.js'

/**
 * Named colour sets a canvas or template can show at once (@caelestis/ui appearance/values.ts),
 * for the signed-in painter's owned colours.
 */

export { COLOUR_PRESETS, type ColourPresetId }

/** The drawable palette indices a preset names now, ascending. */
export const presetColours = (preset: ColourPresetId): number[] =>
  sharedPresetColours(preset, ownedColours())

export const hiddenForPreset = (preset: ColourPresetId): number[] =>
  sharedHiddenForPreset(preset, ownedColours())

export const activeColourPreset = (hidden: readonly number[]): ColourPresetId | null =>
  sharedActivePreset(hidden, ownedColours())
