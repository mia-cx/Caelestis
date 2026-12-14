import { canvasPixelToLatLng } from '@caelestis/shared'
import { expect, it } from 'vitest'
import { lastPixelsFrom } from './friends-alliance.js'

it("reads members' last pixels from the alliance leaderboard, skipping members who hide theirs", () => {
  const pixel = { x: 1_037_381, y: 704_570 }
  const { lat, lng } = canvasPixelToLatLng({ x: pixel.x + 0.5, y: pixel.y + 0.5 })

  const found = lastPixelsFrom([
    { userId: 7, name: 'Ada', pixelsPainted: 12, lastLatitude: lat, lastLongitude: lng },
    // `showLastPixel` off: Wplace leaves the location out.
    { userId: 8, name: 'Bo', pixelsPainted: 3 },
    { userId: 9, name: 'Cy', pixelsPainted: 1, lastLatitude: 0, lastLongitude: 0 },
  ])

  expect([...found.keys()]).toEqual([7])
  const at = found.get(7)
  expect(at && { x: Math.floor(at.x), y: Math.floor(at.y) }).toEqual(pixel)
})
