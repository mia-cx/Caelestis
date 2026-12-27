import { expect, it } from 'vitest'
import { screenRect } from '../export.ts'
import { framingBeside, panelRoom, regionArea, regionsNear } from './room.ts'

it.each([
  ['beside the tools', { width: 1400, height: 824 }],
  ['a sheet on a phone', { width: 390, height: 704 }],
])('a region picked in the panel lands whole in the map it leaves free: %s', (_, size) => {
  // Kyoto's, by Wplace's numbering.
  const region = 200 * 512 + 453
  const place = framingBeside(regionArea(region), size)
  const { left, top, width, height } = screenRect(place, regionArea(region), size)
  const { right, bottom } = panelRoom(size).covers
  expect(left).toBeGreaterThanOrEqual(-1)
  expect(top).toBeGreaterThanOrEqual(-1)
  expect(left + width).toBeLessThanOrEqual(size.width - right + 1)
  expect(top + height).toBeLessThanOrEqual(size.height - bottom + 1)
  const near = regionsNear(place, size, 9)
  expect(near[0]).toBe(region)
  // The eight around it, wherever the panel is.
  expect(near.slice(1).sort((a, b) => a - b)).toEqual(
    [-513, -512, -511, -1, 1, 511, 512, 513].map((step) => region + step),
  )
})

it('lists regions across the date line, and only those on the map at its top', () => {
  const size = { width: 390, height: 704 }
  const corner = framingBeside(regionArea(0), size)
  const near = regionsNear(corner, size, 24)
  expect(new Set(near).size).toBe(24)
  expect(near.slice(0, 4).sort((a, b) => a - b)).toEqual([0, 1, 511, 512])
  expect(near.every((region) => region >= 0)).toBe(true)
})
