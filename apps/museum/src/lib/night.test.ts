import type { StyleSpecification } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { darken, parse } from './night.ts'

/** A slice of OpenFreeMap's Liberty, with its real colours. */
const LIBERTY = {
  version: 8,
  sources: {},
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } },
    { id: 'water', type: 'fill', paint: { 'fill-color': 'rgb(158,189,255)' } },
    { id: 'park', type: 'fill', paint: { 'fill-color': '#d8e8c8' } },
    { id: 'casing', type: 'line', paint: { 'line-color': '#cfcdca' } },
    { id: 'road', type: 'line', paint: { 'line-color': '#fff' } },
    {
      id: 'motorway',
      type: 'line',
      paint: {
        'line-color': ['interpolate', ['linear'], ['zoom'], 5, 'hsl(26,87%,62%)', 6, '#fc8'],
      },
    },
    {
      id: 'label',
      type: 'symbol',
      paint: {
        'text-color': '#333',
        'text-halo-color': 'rgba(255,255,255,0.8)',
        'text-halo-width': 1,
      },
    },
  ],
} as StyleSpecification

/** A layer's paint property from `style`, by id. */
function paint(style: StyleSpecification, id: string, property: string): unknown {
  const layer = style.layers.find((layer) => layer.id === id) as { paint: Record<string, unknown> }
  return layer.paint[property]
}

const lightness = (colour: unknown) => parse(colour as string)?.l ?? Number.NaN
const hue = (colour: unknown) => {
  const lab = parse(colour as string)
  return lab ? (Math.atan2(lab.b, lab.a) * 180) / Math.PI : Number.NaN
}

describe('darken', () => {
  // Proves: a colour style at night reads the right way round, every colour keeping its hue.
  const night = darken(LIBERTY)
  const at = (id: string, property: string) => [
    paint(LIBERTY, id, property),
    paint(night, id, property),
  ]

  it.each([
    [
      'land is as dark as the night background',
      () => {
        const [, land] = at('background', 'background-color')
        expect(lightness(land)).toBeCloseTo(0.2, 2)
      },
    ],
    [
      'water and parks stay darker than land',
      () => {
        const [, land] = at('background', 'background-color')
        for (const id of ['water', 'park'])
          expect(lightness(at(id, 'fill-color')[1])).toBeLessThan(lightness(land))
      },
    ],
    [
      'roads show lighter than land, inside darker casings',
      () => {
        const [, land] = at('background', 'background-color')
        const [, road] = at('road', 'line-color')
        const [, casing] = at('casing', 'line-color')
        expect(lightness(road)).toBeGreaterThan(lightness(casing))
        expect(lightness(casing)).toBeGreaterThan(lightness(land))
      },
    ],
    [
      'text turns light, on a dark halo',
      () => {
        expect(lightness(at('label', 'text-color')[1])).toBeGreaterThan(0.7)
        expect(lightness(at('label', 'text-halo-color')[1])).toBeLessThan(0.3)
      },
    ],
    [
      'colours keep their hue and alpha',
      () => {
        for (const [id, property] of [
          ['water', 'fill-color'],
          ['park', 'fill-color'],
        ]) {
          const [day, dark] = at(id, property)
          expect(Math.abs(hue(dark) - hue(day))).toBeLessThan(3)
        }
        expect(at('label', 'text-halo-color')[1]).toMatch(/,0\.8\)$/)
      },
    ],
    [
      'expressions keep their operators, with each colour in them darkened',
      () => {
        const [, motorway] = at('motorway', 'line-color') as [unknown, unknown[]]
        expect(motorway.slice(0, 3)).toEqual(['interpolate', ['linear'], ['zoom']])
        expect(lightness(motorway[4])).toBeLessThan(lightness('hsl(26,87%,62%)'))
        expect(paint(night, 'label', 'text-halo-width')).toBe(1)
      },
    ],
  ])('%s', (_, check) => check())
})
