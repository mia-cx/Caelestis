import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { markerStyles } from '../gl/marker-frame.js'
import {
  type Appearance,
  DEFAULT_APPEARANCE,
  normaliseAppearance,
  toRgbUnit,
} from './appearance.js'

/**
 * What the map draws for an appearance: the template stamp the template pass reads, and the two
 * crosses the marker renderer receives.
 */
const look = (appearance: Appearance) => {
  const { templateMarker: stamp } = appearance
  const { mismatch, selected } = markerStyles(appearance, WORLD_TEMPLATE_SURFACE, null)
  return {
    stamp: [
      stamp.width,
      stamp.height,
      stamp.rounding,
      stamp.offsetX,
      stamp.offsetY,
      stamp.rotation,
      stamp.opacity,
      stamp.outline,
      stamp.outlineThickness,
    ],
    mismatch: [mismatch.size, mismatch.thickness, mismatch.colour],
    target: [selected.size, selected.thickness, selected.colour],
    switches: [appearance.markMismatch, appearance.markSelectedColour, appearance.dimOthers],
  }
}

/** The same look, read the way the renderer read a record from before marker styles. */
const flatLook = (record: Record<string, number | string | boolean>) => ({
  stamp: [
    record.size,
    record.size,
    record.radius,
    record.translateX,
    record.translateY,
    record.rotation,
    record.opacity,
    record.contrastOutline,
    record.contrastOutlineSize,
  ],
  mismatch: [record.markerSize, record.markerThickness, toRgbUnit(String(record.markerColour))],
  target: [
    record.selectedMarkerSize,
    record.selectedMarkerThickness,
    toRgbUnit(String(record.selectedMarkerColour)),
  ],
  switches: [record.markMismatch, record.markSelectedColour, record.dimOthers],
})

/** A record as the flat model stored it, every field present. */
const flat = (overrides: Record<string, number | string | boolean> = {}) => ({
  size: 0.6,
  radius: 0,
  translateX: 0,
  translateY: 0,
  rotation: 0,
  opacity: 0.85,
  contrastOutline: true,
  contrastOutlineSize: 0.4,
  hiddenColours: [],
  markMismatch: false,
  markUnpainted: false,
  unpaintedLimit: 0.05,
  markerColour: '#ff00ff',
  markerSize: 12,
  markerThickness: 2,
  markSelectedColour: false,
  selectedMarkerColour: '#00e5ff',
  selectedMarkerSize: 12,
  selectedMarkerThickness: 2,
  dimOthers: true,
  otherOpacity: 1,
  otherColour: '#ffff00',
  ...overrides,
})

describe('normaliseAppearance', () => {
  // Proves: a record written before marker styles draws exactly as it did, at the defaults and at
  // the edges of every old range, including a cross whose arms are wider than it is long.
  it.each([
    ['the old defaults', flat()],
    [
      'a diamond with small crosses',
      flat({
        size: 0.5,
        radius: 0.5,
        rotation: 45,
        opacity: 0.65,
        contrastOutlineSize: 0.5,
        markMismatch: true,
        markerSize: 9,
        selectedMarkerSize: 9,
        otherOpacity: 0.15,
      }),
    ],
    [
      'every old range at its edge',
      flat({
        size: 2,
        radius: 1,
        translateX: -1,
        translateY: 1,
        rotation: 360,
        opacity: 0.05,
        contrastOutline: false,
        contrastOutlineSize: 2,
        markerColour: '#123456',
        markerSize: 3,
        markerThickness: 8,
        markSelectedColour: true,
        selectedMarkerColour: '#abcdef',
        selectedMarkerSize: 33,
        selectedMarkerThickness: 1,
        dimOthers: false,
      }),
    ],
  ])('reads %s back with the same look', (_, record) => {
    const read = normaliseAppearance(record)
    expect(read).not.toBeNull()
    if (read !== null) expect(look(read)).toEqual(flatLook(record))
  })

  // Proves: records from before the deformable pixel keep their old stamp, and fields missing from
  // a record take today's defaults instead of NaN.
  it.each([
    [
      'a legacy full pixel',
      { shape: 'full', size: 1 / 3, opacity: 0.7 },
      { width: 0.6, rounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.7 },
    ],
    [
      'a legacy circle in the top-left',
      { shape: 'circle', size: 0.5, anchor: 'tl' },
      { width: 0.5, rounding: 1, offsetX: -0.25, offsetY: -0.25, rotation: 0, opacity: 0.85 },
    ],
    [
      'a legacy top-left triangle',
      { shape: 'triangle', size: 0.5, anchor: 'tl' },
      {
        width: 0.5 * Math.SQRT2,
        rounding: 0,
        offsetX: -1 / Math.SQRT2,
        offsetY: 0,
        rotation: 45,
        opacity: 0.85,
      },
    ],
    [
      'a record from before markers',
      { size: 0.8 },
      { width: 0.8, rounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.85 },
    ],
  ])('reads %s', (_, record, stamp) => {
    const read = normaliseAppearance(record)
    expect(read?.templateMarker).toMatchObject({ ...stamp, height: stamp.width, outline: true })
    expect(read?.mismatchMarker).toEqual(DEFAULT_APPEARANCE.mismatchMarker)
    expect(read?.targetMarker).toEqual(DEFAULT_APPEARANCE.targetMarker)
  })

  // Proves: a record written with marker styles reads back unchanged, so migrating is one-way and
  // a second read never drifts.
  it('reads a marker style record back unchanged', () => {
    const written = normaliseAppearance(flat({ markerSize: 20, markerThickness: 3, size: 1.5 }))
    expect(normaliseAppearance(JSON.parse(JSON.stringify(written)))).toEqual(written)
    expect(normaliseAppearance(DEFAULT_APPEARANCE)).toEqual(DEFAULT_APPEARANCE)
  })

  // Proves: garbage never reaches the renderer: no appearance where nothing was stored, and
  // defaults or clamped values for fields of the wrong type or range.
  it.each([null, undefined, 'square', 7, []])('reads %j as no appearance', (raw) => {
    expect(normaliseAppearance(raw)).toBeNull()
  })

  it('replaces broken fields with defaults and clamps out-of-range ones', () => {
    const read = normaliseAppearance({
      size: Number.NaN,
      markerSize: 'big',
      markerColour: 'magenta',
      targetMarker: { shape: 'blob', width: 500, sides: 7.6, colour: '#GGGGGG', splitSize: 'yes' },
      overflowMarker: 5,
      unpaintedLimit: 9,
    })
    expect(read?.templateMarker.width).toBe(DEFAULT_APPEARANCE.templateMarker.width)
    expect(read?.mismatchMarker).toEqual(DEFAULT_APPEARANCE.mismatchMarker)
    expect(read?.targetMarker).toEqual({
      ...DEFAULT_APPEARANCE.targetMarker,
      width: 64,
      height: 64,
      sides: 8,
    })
    expect(read?.overflowMarker).toEqual(DEFAULT_APPEARANCE.overflowMarker)
    expect(read?.unpaintedLimit).toBe(0.2)
  })
})
