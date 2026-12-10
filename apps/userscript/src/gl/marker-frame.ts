import type { TemplateSurface } from '@caelestis/shared'
import { featureOn } from '../feature-switches.js'
import { onlySelectedColourFor } from '../settings.js'
import { type Appearance, toRgbUnit } from '../templates/appearance.js'
import { type BatchableMarkerWork, batchMarkerWork, type MarkerBatch } from './marker-batching.js'
import { markerSampleRate } from './marker-density.js'
import type { MarkerDrawStyle } from './marker-renderer.js'

/**
 * One frame of markers, the same way on the world map and an alliance artboard: how a template's
 * markers look, and how many of them the viewport budget draws. Hosts supply only where each batch
 * lands.
 */

/**
 * A template's two marker looks: its mismatches, and the remaining pixels of the colour selected
 * in Wplace's paint drawer (null while it is closed).
 */
export const markerStyles = (
  appearance: Appearance,
  surface: TemplateSurface,
  selected: number | null,
): { readonly mismatch: MarkerDrawStyle; readonly selected: MarkerDrawStyle } => ({
  mismatch: {
    marker: appearance.mismatchMarker,
    colour: toRgbUnit(appearance.mismatchMarker.colour),
    // One switch above both: off means every marker is drawn the same, and the fade and the second
    // colour keep their values for whenever it goes back on.
    otherColour:
      !appearance.dimOthers || appearance.otherColour === null
        ? null
        : toRgbUnit(appearance.otherColour),
    otherOpacity: appearance.dimOthers ? appearance.otherOpacity : 1,
    selected:
      onlySelectedColourFor(surface) && featureOn('selected-colour') && selected !== null
        ? selected
        : -1,
  },
  selected: {
    marker: appearance.targetMarker,
    colour: toRgbUnit(appearance.targetMarker.colour),
    otherColour: null,
    otherOpacity: 1,
    selected: -1,
  },
})

/**
 * Batch the frame's marker work and thin each kind to the viewport budget, counted on the points
 * `visiblePoints` says are on screen. Selected-colour markers come first: the selected colour is a
 * guide, a real mismatch is the error signal, and it wins where they meet.
 */
export const budgetMarkers = <Work extends BatchableMarkerWork>(
  selected: readonly Work[],
  mismatch: readonly Work[],
  visiblePoints: (work: Work) => number,
  budget: number,
) => {
  const rate = (work: readonly Work[]): number =>
    markerSampleRate(
      work.reduce((total, one) => total + visiblePoints(one), 0),
      budget,
    )
  const selectedSampleRate = rate(selected)
  const mismatchSampleRate = rate(mismatch)
  const sampled = (work: readonly Work[], sampleRate: number) =>
    batchMarkerWork(work).map((batch): MarkerBatch<Work> & { readonly sampleRate: number } => ({
      ...batch,
      sampleRate,
    }))
  return {
    selectedSampleRate,
    mismatchSampleRate,
    batches: [...sampled(selected, selectedSampleRate), ...sampled(mismatch, mismatchSampleRate)],
  }
}
