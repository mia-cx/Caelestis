import { describe, expect, it } from 'vitest'
import {
  DEFAULT_APPEARANCE,
  type MarkerStyle,
  markerCorners,
  markerDefault,
  withMarkerUnit,
  withMarkerValue,
} from '../src/appearance/values.js'

const template = DEFAULT_APPEARANCE.templateMarker
const cross = DEFAULT_APPEARANCE.mismatchMarker

/** How far each corner sits from the centre on screen, at `screenPerArt`. */
const onScreen = (style: MarkerStyle, screenPerArt: number): number[] =>
  markerCorners(style, style.unit === 'art' ? screenPerArt : 1).map(({ x, y }) =>
    Math.round(Math.hypot(x, y) * 1e6),
  )

describe('marker style', () => {
  // Proves: switching a unit converts every length it covers at the zoom it happens at, so the
  // marker looks the same on screen at that moment, and the outline converts on its own.
  it('keeps the look on screen when a unit switches', () => {
    const style = { ...template, shape: 'star', outerRounding: 0.05, offsetX: 0.25 } as const
    const screen = withMarkerUnit(style, 'unit', 'screen', 24)
    expect(screen.unit).toBe('screen')
    expect(screen.offsetX).toBeCloseTo(6)
    expect(screen.outerRounding).toBeCloseTo(1.2)
    expect(onScreen(screen, 24)).toEqual(onScreen(style, 24))
    expect(screen.outlineThickness).toBe(style.outlineThickness)
    expect(withMarkerUnit(style, 'outlineUnit', 'screen', 24).outlineThickness).toBeCloseTo(1.2)
  })

  // Proves: a length past the new unit's range stops at its edge rather than being refused.
  it('clamps a converted length to its range', () => {
    expect(withMarkerUnit(cross, 'unit', 'art', 4).length).toBe(2)
  })

  // Proves: a reset in a unit other than the default's goes to the default converted.
  it('reads a default in the current unit', () => {
    const screen = withMarkerUnit(template, 'unit', 'screen', 10)
    expect(markerDefault(screen, template, 'size', 10)).toBe(6)
    expect(markerDefault(template, template, 'size', 10)).toBe(0.6)
  })

  // Proves: changing what sets the symmetry keeps the rotation at its place along the slider.
  it('keeps the rotation in place when the count or shape changes', () => {
    const square = { ...template, rotation: 45 }
    expect(withMarkerValue(square, 'sides', 3).rotation).toBe(60)
    expect(withMarkerValue(square, 'shape', 'sprite').rotation).toBe(180)
    expect(withMarkerValue({ ...template, rotation: -20 }, 'sides', 6).rotation).toBe(-13)
  })

  // Proves: separating width and height starts at the polygon's own proportions, so nothing
  // jumps, and joining them again keeps the longer side.
  it('splits a polygon without changing it', () => {
    const triangle = withMarkerValue({ ...template, sides: 3 }, 'size', 1)
    const split = withMarkerValue(triangle, 'splitSize', true)
    expect(onScreen(split, 1)).toEqual(onScreen(triangle, 1))
    expect(withMarkerValue(split, 'splitSize', false).size).toBe(1)
  })
})
