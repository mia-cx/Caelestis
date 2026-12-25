import { expect, it } from 'vitest'
import { screenRect } from '../export.ts'
import { framingBeside, panelRoom, regionArea, regionInView } from './room.ts'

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
  expect(regionInView(place, size)).toBe(region)
})
