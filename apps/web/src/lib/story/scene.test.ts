import { expect, test } from 'vitest'
import { type Camera, cameraAt, type Glide } from './scene.js'

const camera = (x: number, cellSize: number): Camera => ({ x, y: 0, cellSize, fx: 0.5, fy: 0.5 })
const glide = (from: Camera, to: Camera): Glide => ({
  from,
  to,
  start: 0,
  duration: 1000,
  width: 1000,
})

test('a long pan pulls out midway and lands on its stop without a jump', () => {
  const flight = glide(camera(0, 20), camera(2000, 20))

  const start = cameraAt(flight, 0)
  const middle = cameraAt(flight, 500)
  const landing = cameraAt(flight, 999)

  expect(start.x).toBeCloseTo(0)
  expect(start.cellSize).toBeCloseTo(20)
  expect(middle.x).toBeCloseTo(1000)
  expect(middle.cellSize).toBeLessThan(5)
  expect(landing.x).toBeCloseTo(2000, 0)
  expect(landing.cellSize).toBeCloseTo(20, 1)
  expect(cameraAt(flight, 1000)).toEqual(flight.to)
})

test('a zoom in place stays put and changes scale evenly', () => {
  const flight = glide(camera(10, 1), camera(10, 64))

  const middle = cameraAt(flight, 500)

  expect(middle.x).toBe(10)
  expect(middle.cellSize).toBeCloseTo(8)
})
