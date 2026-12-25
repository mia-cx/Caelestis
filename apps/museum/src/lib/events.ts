import type { Rect } from './export.ts'

/** A Wplace event that took place in one area of the map. */
export type WplaceEvent = {
  id: 'territory-2026' | 'christmas-2026'
  /** Its area in canvas pixels, from Wplace's own client. */
  area: Rect
  /** When it ran, in Unix milliseconds: from `start` until just before `end`. */
  start: number
  end: number
}

const square = (x: number, y: number, side: number): Rect => ({
  x: [x, x + side],
  y: [y, y + side],
})

export const EVENTS: readonly WplaceEvent[] = [
  {
    id: 'territory-2026',
    area: square(635_000, 1_027_000, 2_000),
    start: Date.parse('2026-11-27T16:00Z'),
    end: Date.parse('2026-11-30T16:00Z'),
  },
  {
    id: 'christmas-2026',
    // 159 albums of 72 pixels a side, the middle one's corner at (466000, 35000).
    area: square(466_000 - 79 * 72, 35_000 - 79 * 72, 159 * 72),
    start: Date.parse('2026-12-24T15:00Z'),
    end: Date.parse('2026-12-31T15:00Z'),
  },
]

const NO_EVENTS: WplaceEvent[] = []

/** The events running at `t`, in Unix milliseconds. */
export const eventsAt = (t: number): WplaceEvent[] => {
  const active = EVENTS.filter(({ start, end }) => t >= start && t < end)
  return active.length > 0 ? active : NO_EVENTS
}
