import { describe, expect, it } from 'vitest'
import { toMidGrey } from '../src/appearance/sprite.js'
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

describe('sprite processing', () => {
  /** RGBA bytes of opaque pixels in the given greys, plus one transparent white one. */
  const image = (...greys: number[]) =>
    new Uint8ClampedArray([...greys.flatMap((grey) => [grey, grey, grey, 255]), 255, 255, 255, 0])
  /** The opaque pixels' average grey, 0..1. */
  const average = (data: Uint8ClampedArray, opaque: number) => {
    let sum = 0
    for (let i = 0; i < opaque; i++) sum += data[i * 4] as number
    return sum / opaque / 255
  }

  // Proves: a sprite averages 50% grey, so its tint averages the marker colour; a gamma keeps
  // black and white in place, and transparent pixels neither count nor lose their alpha.
  it('bends a sprite to average 50% grey', () => {
    const dark = image(0, 40, 60, 255)
    toMidGrey(dark)
    expect(average(dark, 4)).toBeCloseTo(0.5, 2)
    expect([dark[0], dark[12], dark[19]]).toEqual([0, 255, 0])
  })

  // Proves: an image a gamma cannot move, like all white, still shifts to 50%.
  it('shifts an all-white sprite to 50% grey', () => {
    const white = image(255, 255)
    toMidGrey(white)
    expect(average(white, 2)).toBeCloseTo(0.5, 2)
  })
})
