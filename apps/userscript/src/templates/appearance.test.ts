import { describe, expect, it } from 'vitest'
import {
  type Appearance,
  DEFAULT_APPEARANCE,
  type MarkerStyle,
  normaliseAppearance,
  pixelStylePresetOf,
} from './appearance.js'

/** Rounded, so a value that went through a turn and back compares equal. */
const r = (value: number): number => Math.round(value * 1e9) / 1e9 + 0

/** Where a marker's centre lands, in its unit: the offset along its turned axes. */
const centre = (style: MarkerStyle): [number, number] => {
  const turn = (style.rotation * Math.PI) / 180
  return [
    r(style.offsetX * Math.cos(turn) - style.offsetY * Math.sin(turn)),
    r(style.offsetX * Math.sin(turn) + style.offsetY * Math.cos(turn)),
  ]
}

/** What the map draws for a template marker: a square in art pixels, and its outline. */
const stampLook = (style: MarkerStyle) => ({
  shape: [style.shape, style.sides, style.unit],
  size: r(style.size),
  corners: r(style.outerRounding),
  centre: centre(style),
  rotation: style.rotation,
  opacity: style.opacity,
  outline: [style.outline, style.outlineUnit, r(style.outlineThickness)],
})

/** What the map draws for a point marker: a cross in screen pixels. */
const crossLook = (style: MarkerStyle) => ({
  shape: [style.shape, style.arms, style.unit],
  length: style.length,
  thickness: style.thickness,
  rotation: style.rotation,
  colour: style.colour,
})

const look = (appearance: Appearance) => ({
  stamp: stampLook(appearance.templateMarker),
  mismatch: crossLook(appearance.mismatchMarker),
  target: crossLook(appearance.targetMarker),
  switches: [appearance.markMismatch, appearance.markSelectedColour, appearance.dimOthers],
})

/**
 * The look a record from before marker styles drew: a square stamp of `size` canvas pixels whose
 * corner radius was `radius` of half of it, offset then turned, with an outline an eighth of
 * `contrastOutlineSize` canvas pixels wide; and "+" crosses of whole CSS pixels, whose arms filled
 * the cross once they were wider than it.
 */
const flatLook = (record: ReturnType<typeof flat>) => {
  const turn = (record.rotation * Math.PI) / 180
  const cross = (size: number, thickness: number, colour: string) => ({
    shape: ['cross', 4, 'screen'],
    length: size,
    thickness: Math.min(thickness, size),
    rotation: 0,
    colour,
  })
  return {
    stamp: {
      shape: ['polygon', 4, 'art'],
      size: record.size,
      corners: r((record.radius * record.size) / 2),
      centre: [
        r(record.translateX * Math.cos(turn) - record.translateY * Math.sin(turn)),
        r(record.translateX * Math.sin(turn) + record.translateY * Math.cos(turn)),
      ],
      // A square repeats every quarter turn.
      rotation: record.rotation === 360 ? 0 : record.rotation,
      opacity: record.opacity,
      outline: [record.contrastOutline, 'art', r(record.contrastOutlineSize / 8)],
    },
    mismatch: cross(record.markerSize, record.markerThickness, record.markerColour),
    target: cross(
      record.selectedMarkerSize,
      record.selectedMarkerThickness,
      record.selectedMarkerColour,
    ),
    switches: [record.markMismatch, record.markSelectedColour, record.dimOthers],
  }
}

/** A record as the flat model stored it, every field present. */
const flat = (overrides: Partial<Record<string, number | string | boolean>> = {}) => ({
  size: 0.6,
  radius: 0,
  translateX: 0,
  translateY: 0,
  rotation: 0,
  opacity: 0.85,
  contrastOutline: true,
  contrastOutlineSize: 0.4,
  hiddenColours: [] as number[],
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
  ...(overrides as object),
})

/** A style as the first marker style model stored it. */
const firstStyle = (overrides: Record<string, unknown> = {}) => ({
  shape: 'polygon',
  sides: 4,
  points: 5,
  innerRadius: 0.5,
  thickness: 0.2,
  width: 0.6,
  height: 0.6,
  splitSize: false,
  rounding: 0,
  rotation: 0,
  offsetX: 0,
  offsetY: 0,
  opacity: 0.85,
  scaleWithZoom: true,
  outline: true,
  outlineThickness: 0.4,
  colour: '#ffffff',
  ...overrides,
})

const firstCross = (overrides: Record<string, unknown> = {}) =>
  firstStyle({
    shape: 'cross',
    thickness: 2 / 12,
    width: 12,
    height: 12,
    opacity: 1,
    scaleWithZoom: false,
    outline: false,
    colour: '#ff00ff',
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
  ])('reads a flat record of %s back with the same look', (_, record) => {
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
      { size: 0.6, outerRounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.7 },
    ],
    [
      'a legacy circle in the top-left',
      { shape: 'circle', size: 0.5, anchor: 'tl' },
      {
        size: 0.5,
        outerRounding: 0.25,
        offsetX: -0.25,
        offsetY: -0.25,
        rotation: 0,
        opacity: 0.85,
      },
    ],
    [
      'a legacy top-left triangle',
      { shape: 'triangle', size: 0.5, anchor: 'tl' },
      {
        size: 0.5 * Math.SQRT2,
        outerRounding: 0,
        offsetX: -1 / Math.SQRT2,
        offsetY: 0,
        rotation: 45,
        opacity: 0.85,
      },
    ],
    [
      'a record from before markers',
      { size: 0.8 },
      { size: 0.8, outerRounding: 0, offsetX: 0, offsetY: 0, rotation: 0, opacity: 0.85 },
    ],
  ])('reads %s', (_, record, stamp) => {
    const read = normaliseAppearance(record)
    expect(read?.templateMarker).toMatchObject({ ...stamp, unit: 'art', outline: true })
    expect(read?.mismatchMarker).toEqual(DEFAULT_APPEARANCE.mismatchMarker)
    expect(read?.targetMarker).toEqual(DEFAULT_APPEARANCE.targetMarker)
  })

  // Proves: a record of the first marker style model, whose lengths were fractions, reads back
  // drawing the same shapes at the same sizes, so the defaults and presets it held still match.
  it('reads a first-model record back with the same look', () => {
    const read = normaliseAppearance({
      ...flat(),
      templateMarker: firstStyle({
        width: 0.45,
        height: 0.45,
        rounding: 0.5,
        rotation: 45,
        opacity: 1,
      }),
      mismatchMarker: firstCross({ width: 20, thickness: 0.15, colour: '#123456' }),
      targetMarker: firstCross({ colour: '#00e5ff' }),
      overflowMarker: firstCross({ rotation: 45, colour: '#ff3b30' }),
    })
    expect(read?.templateMarker).toMatchObject({
      shape: 'polygon',
      sides: 4,
      unit: 'art',
      size: 0.45,
      outerRounding: 0.1125,
      rotation: 45,
      outline: true,
      outlineUnit: 'art',
      outlineThickness: 0.05,
    })
    expect(pixelStylePresetOf(read?.templateMarker as MarkerStyle)).toBe('diamond')
    expect(read?.mismatchMarker).toMatchObject({
      shape: 'cross',
      unit: 'screen',
      length: 20,
      thickness: 3,
      colour: '#123456',
    })
    expect(read?.targetMarker).toEqual(DEFAULT_APPEARANCE.targetMarker)
    expect(read?.overflowMarker).toEqual(DEFAULT_APPEARANCE.overflowMarker)
  })

  // Proves: a first-model rotation past the shape's new range folds back to one that looks the
  // same, and its offset turns with it, so the stamp stays where it was.
  it('folds a first-model rotation into range without moving the stamp', () => {
    const stored = firstStyle({ width: 0.5, rotation: 100, offsetX: 0.5, offsetY: 0 })
    const read = normaliseAppearance({ templateMarker: stored })?.templateMarker as MarkerStyle
    expect(read.rotation).toBe(10)
    expect(centre(read)).toEqual([
      r(0.5 * Math.cos((100 * Math.PI) / 180)),
      r(0.5 * Math.sin((100 * Math.PI) / 180)),
    ])
  })

  // Proves: a record written with today's marker styles reads back unchanged, so migrating is
  // one-way and a second read never drifts.
  it('reads a marker style record back unchanged', () => {
    const written = normaliseAppearance(flat({ markerSize: 20, markerThickness: 3, size: 1.5 }))
    expect(normaliseAppearance(JSON.parse(JSON.stringify(written)))).toEqual(written)
    expect(normaliseAppearance(DEFAULT_APPEARANCE)).toEqual(DEFAULT_APPEARANCE)
    const sprite = {
      ...DEFAULT_APPEARANCE,
      targetMarker: {
        ...DEFAULT_APPEARANCE.targetMarker,
        shape: 'sprite',
        sprite: 'data:image/png;base64,iVBORw0KGgo=',
        rotation: -120,
      },
    }
    expect(normaliseAppearance(sprite)).toEqual(sprite)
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
      targetMarker: {
        unit: 'screen',
        shape: 'blob',
        length: 500,
        arms: 7.6,
        colour: '#GGGGGG',
        splitSize: 'yes',
        sprite: 'https://example.com/a.png',
      },
      overflowMarker: 5,
      unpaintedLimit: 9,
    })
    expect(read?.templateMarker.size).toBe(DEFAULT_APPEARANCE.templateMarker.size)
    expect(read?.mismatchMarker).toEqual(DEFAULT_APPEARANCE.mismatchMarker)
    expect(read?.targetMarker).toEqual({ ...DEFAULT_APPEARANCE.targetMarker, length: 64, arms: 8 })
    expect(read?.overflowMarker).toEqual(DEFAULT_APPEARANCE.overflowMarker)
    expect(read?.unpaintedLimit).toBe(0.2)
  })
})
