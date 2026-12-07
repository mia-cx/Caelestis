import { decodePng } from '@caelestis/shared'
import { expect, test } from 'vitest'
import { TILE_SIZE } from '../story/sky.js'
import { sky, tilePng } from './sky-tiles.js'

test('a prerendered sky tile decodes to the pixels the browser would build', async () => {
  const [tile] = sky.prerendered().filter(({ level }) => level === 3)
  if (!tile) throw new Error('the sky has no far tiles')

  const decoded = await decodePng(tilePng(tile.level, tile.x, tile.y))

  expect(decoded.width).toBe(TILE_SIZE)
  expect(decoded.height).toBe(TILE_SIZE)
  expect([...decoded.pixels]).toEqual([...sky.pixels(tile.level, tile.x, tile.y)])
})
