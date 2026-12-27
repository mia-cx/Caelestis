import type { LayoutRect } from '@caelestis/shared'
import { expect, it } from 'vitest'
import { placeCard, placeLabels } from './place.js'

const overlaps = (a: LayoutRect, b: LayoutRect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const at = (point: { x: number; y: number } | null, size: { w: number; h: number }): LayoutRect => {
  if (point === null) throw new Error('nothing was placed')
  return { ...point, ...size }
}

/** A 40px button in a phone's left or right column. */
const button = (x: number, y: number): LayoutRect => ({ x, y, w: 40, h: 40 })
const phone = { width: 360, height: 640 }
const paint = { x: 90, y: 590, w: 180, h: 40 }

it('keeps the card off Paint on a screen with no free spot for it', () => {
  // Buttons all over the screen, so every spot covers something.
  const crowded = Array.from({ length: 70 }, (_, i) => button((i % 7) * 52, Math.floor(i / 7) * 58))
  const size = { w: 320, h: 180 }
  const card = placeCard(size, {
    viewport: phone,
    paint,
    keepClear: [...crowded, paint],
    near: button(310, 590),
    held: null,
  })
  expect(overlaps(at(card, size), paint)).toBe(false)
  expect(card.y + size.h).toBeLessThanOrEqual(phone.height)
})

it('puts the card in the free part of the screen, near the button it is about', () => {
  const size = { w: 200, h: 100 }
  const moon = button(312, 590)
  const star = button(312, 540)
  const place = (held: { x: number; y: number } | null, timer: number) =>
    placeCard(size, {
      viewport: phone,
      paint,
      keepClear: [{ ...paint, w: paint.w + timer }, moon, star],
      near: moon,
      held,
    })
  const card = place(null, 0)
  for (const other of [paint, moon, star]) expect(overlaps(at(card, size), other)).toBe(false)
  expect(card.y).toBeGreaterThan(phone.height / 2)
  // Paint's timer changes its width every second; the card stays put.
  expect(place(card, 6)).toEqual(card)
})

it('puts each label beside its button, and leaves out one that would cover another button', () => {
  const size = { w: 100, h: 24 }
  const left = button(8, 300)
  const right = button(312, 300)
  // Boxed in: a neighbour beside it, above it and below it.
  const stuck = button(8, 100)
  const around = [button(60, 100), button(8, 60), button(8, 142)]
  const onScreen = [left, right, stuck, ...around]
  const [beside, opposite, none] = placeLabels(
    [left, right, stuck].map((rect) => ({ rect, size })),
    onScreen,
    phone,
  )
  expect(beside).toEqual({ x: 56, y: 308 })
  expect(opposite).toEqual({ x: 204, y: 308 })
  expect(none).toBeNull()
})
