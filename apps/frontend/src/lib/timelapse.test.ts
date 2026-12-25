import { millis, seconds, WORLD_PIXELS } from '@caelestis/shared'
import { describe, expect, it } from 'vitest'
import { server, template } from '../tests/fixtures'
import {
  historyPeriod,
  largestGroup,
  museumRecords,
  playbackSpeed,
  speedToFit,
  timelapsePeriod,
  transportScale,
} from './timelapse.js'

it('steps through every recorded second when the range is short', () => {
  const short = transportScale(100, 160)
  expect(short.steps).toBe(60)
  expect(short.toStep(130)).toBe(30)
  expect(short.toTime(30)).toBe(130)
  const empty = transportScale(100, 100)
  expect(empty.steps).toBe(1)
  expect(empty.toStep(100)).toBe(0)
  expect(empty.toTime(1)).toBe(100)
})

it.each([
  { span: 604_800, ms: 10_000, speed: 5.9 },
  { span: 604_800, ms: 60_000, speed: 0.98 },
  { span: 86_400, ms: 60_000, speed: 0.14 },
  { span: 7_200, ms: 10_000, speed: 0.07 },
  // Slower than the minimum speed, or nothing to play.
  { span: 7_200, ms: 30_000, speed: null },
  { span: 0, ms: 10_000, speed: null },
])('fits $span recorded seconds into $ms ms at $speed×', ({ span, ms, speed }) => {
  expect(speedToFit(span, ms)).toBe(speed)
})

it('keeps a typed speed within what the museum plays, a year a second', () => {
  expect(playbackSpeed(40)).toBe(40)
  expect(playbackSpeed(0.001)).toBe(0.05)
  // 31,536,000 recorded seconds at 3,600 per 350 ms.
  expect(playbackSpeed(1e9)).toBe(3_066)
  for (const invalid of [0, -3, Number.NaN, Infinity, 'fast'])
    expect(playbackSpeed(invalid)).toBeNull()
})

it('has a timelapse only for Wplace’s main map', () => {
  expect(museumRecords({ season: 0 }, server)).toBe(true)
  expect(museumRecords({ season: 1 }, server)).toBe(false)
  expect(museumRecords({ season: 0 }, { ...server, capture: 1 })).toBe(false)
  expect(museumRecords(null, null)).toBe(false)
})

describe('when a scope’s graph and its timelapse run', () => {
  const created = (at: number, start: number | null = null) => ({
    createdAt: millis(at * 1_000),
    finishedAt: null,
    progressWindow: { start: start === null ? null : seconds(start), end: null },
  })
  const frozen = { ...created(300), timelapseFrozenAt: millis(600_000) }

  it.each([
    ['the earliest template', [created(500), created(300)], [], 300],
    ['a later start date', [created(300, 400)], [], 400],
    [
      'the first import inside a template’s dates',
      [created(300)],
      [
        [90, 0],
        [100, 4],
      ],
      100,
    ],
    ['its end, when created after it', [created(2_000)], [], 1_000],
  ] as const)('both start at %s', (_name, templates, imported, from) => {
    const samples = imported.map(([at, total]) => ({ at, total }))
    const history = historyPeriod(templates, samples, 1_000)
    expect(history).toEqual({ from, to: 1_000 })
    expect(timelapsePeriod(templates, history, 1_000)).toEqual({ from, to: 1_000, running: true })
  })

  it.each([
    ['frozen', [frozen], 1_000, 600, false],
    ['frozen, then finished', [{ ...frozen, finishedAt: millis(800_000) }], 800, 600, false],
    [
      'past its end date',
      [{ ...created(300), progressWindow: { start: null, end: seconds(700) } }],
      699,
      699,
      false,
    ],
    ['frozen beside one still running', [frozen, created(400)], 1_000, 1_000, true],
    [
      'frozen beside one frozen later',
      [frozen, { ...frozen, timelapseFrozenAt: millis(700_000) }],
      1_000,
      700,
      false,
    ],
  ])('end where they should with a template %s', (_name, templates, graph, timelapse, running) => {
    const history = historyPeriod(templates, [], 1_000)
    expect(history).toEqual({ from: 300, to: graph })
    expect(timelapsePeriod(templates, history, 1_000)).toEqual({
      from: 300,
      to: timelapse,
      running,
    })
  })

  it('end at the freeze when progress counts from after it', () => {
    const templates = [{ ...created(300, 800), timelapseFrozenAt: millis(600_000) }]
    const history = historyPeriod(templates, [], 1_000)
    expect(history).toEqual({ from: 800, to: 1_000 })
    expect(timelapsePeriod(templates, history, 1_000)).toEqual({
      from: 600,
      to: 600,
      running: false,
    })
  })
})

describe('the group a folder opens on', () => {
  const at = (id: string, minX: number, minY: number, totalPixels: number) =>
    template({
      id,
      totalPixels,
      bbox: { minX, minY, maxX: (minX + 100) % WORLD_PIXELS, maxY: minY + 100 },
    })
  const ids = (group: ReturnType<typeof largestGroup>) => group.templates.map(({ id }) => id)

  it('is the neighbours with the most pixels, linked in a chain', () => {
    const chain = [0, 1, 2].map((step) => at(`eu${step}`, 1_000_000 + step * 15_000, 700_000, 40))
    const far = at('us', 500_000, 700_000, 100)
    expect(ids(largestGroup([far, ...chain]))).toEqual(['eu0', 'eu1', 'eu2'])
  })

  it('joins neighbours on both sides of the world seam', () => {
    const group = largestGroup([
      at('west', WORLD_PIXELS - 5_000, 0, 1),
      at('elsewhere', 1_000_000, 0, 1),
      at('east', 3_000, 0, 1),
    ])
    expect(ids(group)).toEqual(['west', 'east'])
  })

  it('takes in where a template was before it moved, unless that is far away', () => {
    const near = { minX: 1_005_000, minY: 700_000, maxX: 1_005_100, maxY: 700_100 }
    const far = { minX: 200_000, minY: 700_000, maxX: 200_100, maxY: 700_100 }
    const moved = at('moved', 1_000_000, 700_000, 4)
    const group = largestGroup([moved], new Map([['moved', [far, near]]]))
    expect(group).toEqual({ templates: [moved], areas: new Map([['moved', [near]]]) })
  })
})
