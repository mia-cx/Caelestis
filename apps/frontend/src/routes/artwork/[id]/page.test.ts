// @vitest-environment happy-dom
import {
  DAY_SECONDS,
  millis,
  readScopeHistory,
  type ScopeHistoryRange,
  type ScopeTemplate,
  seconds,
} from '@caelestis/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STORAGE_KEYS, THEMES } from '#lib/deployment.js'
import type { AppState } from '#lib/state/app.svelte.js'
import { appState, template as artwork, manifest, server } from '../../../tests/fixtures'
import { FakeMuseum } from '../../../tests/museum'

// The timelapse and the pace chart both render for real, so their link runs both ways through the
// stats panel.
const fixture = vi.hoisted(() => ({
  app: null as unknown as AppState,
  api: {
    getArchiveHistory: vi.fn(),
    getChunk: vi.fn(),
    getContributions: vi.fn(),
    getHistory: vi.fn(),
    getTemplateProgressHistory: vi.fn(),
    getScopeProgressHistory: vi.fn(),
    getLeaderboard: vi.fn(),
    getPainterHistory: vi.fn(),
    getPainterTotals: vi.fn(),
  },
}))
vi.mock('$app/state', () => ({ page: { params: { id: 'dense' } } }))
vi.mock('#lib/state/app.svelte.js', async (original) => ({
  ...(await original<typeof import('#lib/state/app.svelte.js')>()),
  useApp: () => fixture.app,
}))
vi.mock('#lib/api/client.js', () => fixture.api)

import Page from './+page.svelte'

let mounted: ReturnType<typeof mount> | null = null
let museum: FakeMuseum
const start = 1_800_000_000
const template = artwork({
  id: 'dense',
  name: 'Dense history',
  version: 'v1',
  bbox: { minX: 1_037_000, minY: 704_000, maxX: 1_037_160, maxY: 704_090 },
  totalPixels: 1,
  chunks: [{ tile: '1037/704', hash: 'art' }],
  createdAt: millis(start * 1_000),
  updatedAt: millis(start * 1_000),
})
/** Async turns the stats panel's one-after-another reads may take before the chart mounts. */
const MAX_MOUNT_TURNS = 20

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((start + 7_200) * 1_000)
  localStorage.clear()
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  // Chart tweens become cuts, so the playhead maps through the settled window.
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
  fixture.app = appState({
    manifest: manifest({ season: 0, templates: [template] }),
    statuses: [
      { templateId: 'dense', correct: 1, wrong: 0, blank: 0, total: 1, observedAt: millis(0) },
    ],
  })
  // The museum runs half an hour behind.
  museum = new FakeMuseum([(start - DAY_SECONDS) * 1_000, (start + 5_400) * 1_000])
  fixture.api.getChunk.mockReset().mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
  fixture.api.getArchiveHistory
    .mockReset()
    .mockResolvedValue({ source: 'eralyon', basis: null, samples: [], frames: [] })
  fixture.api.getHistory.mockReset().mockResolvedValue({ buckets: [] })
  fixture.api.getTemplateProgressHistory.mockReset().mockResolvedValue({
    samples: [{ at: start + 60, correct: 1, mismatched: 0, total: 1 }],
  })
  // The server sums a scope from each template's own reads; this sums the mocked ones the same way.
  fixture.api.getScopeProgressHistory
    .mockReset()
    .mockImplementation((templates: readonly ScopeTemplate[], range: ScopeHistoryRange) =>
      readScopeHistory(
        templates,
        {
          archive: ({ id }) => fixture.api.getArchiveHistory(id),
          progress:
            ({ id }, notBefore) =>
            async (from, to) =>
              (await fixture.api.getTemplateProgressHistory(id, from, to, notBefore)).samples,
        },
        range,
        { concurrency: 4 },
      ),
    )
  fixture.api.getContributions.mockReset().mockResolvedValue({ days: [] })
  fixture.api.getLeaderboard.mockReset().mockResolvedValue({ entries: [] })
  fixture.api.getPainterHistory.mockReset().mockResolvedValue({ buckets: [] })
  fixture.api.getPainterTotals.mockReset().mockResolvedValue({ painters: [] })
})

afterEach(async () => {
  if (mounted) await unmount(mounted)
  mounted = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

const chart = (): SVGSVGElement | null => {
  const found = document.querySelector('svg[role="img"]')
  if (!(found instanceof SVGSVGElement)) return null
  found.getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 240 }) as DOMRect
  return found
}
const show = async () => {
  mounted = mount(Page, { target: document.body })
  flushSync()
  for (let turn = 0; chart() === null; turn += 1) {
    if (turn === MAX_MOUNT_TURNS) throw new Error('the pace chart never mounted')
    await vi.advanceTimersByTimeAsync(0)
    flushSync()
  }
  // The museum's frame, its greeting and its first state each take a turn.
  for (let turn = 0; turn < 3; turn += 1) await settle()
}
const click = (label: string) => {
  const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(button).not.toBeNull()
  button?.click()
  flushSync()
}
const position = () =>
  Number(
    document.querySelector('[aria-label="timelapse position"]')?.getAttribute('data-playhead'),
  ) - start
/** Lets messages between the page and the museum arrive. */
const settle = async () => {
  await vi.advanceTimersByTimeAsync(1)
  flushSync()
}
/** Plays the museum on for `ms` of viewing. */
const play = async (ms: number) => {
  museum.play(ms)
  await settle()
}
const paused = (): boolean => document.querySelector('[aria-label="play timelapse"]') !== null
const shownTime = () =>
  document.querySelector('[aria-label="timelapse position"]')?.getAttribute('aria-valuetext')
/** The chart's full range, read from the window grips, maps time across the 544px plot. */
const px = (t: number): number => {
  const from = Number(document.querySelector('[data-handle="head"]')?.getAttribute('aria-valuemin'))
  const to = Number(document.querySelector('[data-handle="tail"]')?.getAttribute('aria-valuemax'))
  return 48 + ((t - from) / (to - from)) * 544
}
const playheadX = (): number | null => {
  const line = document.querySelector('[data-playhead] line')
  return line === null ? null : Number(line.getAttribute('x1'))
}
const pointer = (type: string, init: PointerEventInit): PointerEvent =>
  new PointerEvent(type, { bubbles: true, clientY: 100, pointerType: 'mouse', ...init })
const clickChart = (t: number) => {
  chart()?.dispatchEvent(pointer('pointerdown', { clientX: px(t) }))
  window.dispatchEvent(pointer('pointerup', { clientX: px(t) }))
  flushSync()
}

it('opens paused at the end, on the template’s own period and area', async () => {
  await show()
  const frame = document.querySelector('iframe')
  const { origin, pathname, searchParams } = new URL(frame?.src ?? '')
  expect(origin + pathname).toBe('https://wplace.museum/embed')
  // The address tells the museum's server when, never where: the artwork may be a draft.
  expect(Object.fromEntries(searchParams)).toEqual({
    interactive: 'true',
    controls: 'false',
    t: new Date(start * 1_000).toISOString(),
    end: new Date((start + 7_200) * 1_000).toISOString(),
  })
  expect(museum.sent('span')).toEqual([{ type: 'span', start: start * 1_000 }])
  expect(museum.sent('fit')).toEqual([
    { type: 'fit', x: [1_037_000, 1_037_160], y: [704_000, 704_090], animate: false },
  ])
  expect(position()).toBe(7_200)
  expect(paused()).toBe(true)
  expect(museum.embed.state.playing).toBe(false)
})

it('moves the map live while the graph’s playhead is dragged, and stays there', async () => {
  await show()
  clickChart(start + 200)
  click('play timelapse')
  await settle()
  await play(20)
  const from = position()
  expect(from).toBeGreaterThan(200)

  chart()?.dispatchEvent(pointer('pointerdown', { clientX: px(start + from) }))
  for (const at of [1_800, 3_600]) {
    window.dispatchEvent(pointer('pointermove', { clientX: px(start + at) }))
    flushSync()
    expect(position()).toBe(at)
    expect(museum.embed.state.time).toBe((start + at) * 1_000)
    expect(playheadX()).toBeCloseTo(px(start + at), 5)
  }
  window.dispatchEvent(pointer('pointerup', { clientX: px(start + 3_600) }))
  await settle()

  expect(museum.embed.state).toMatchObject({
    playing: false,
    scrubbing: false,
    time: (start + 3_600) * 1_000,
  })
  await play(1_000)
  expect(position()).toBe(3_600)
  expect(paused()).toBe(true)
})

it.each([false, true])(
  'puts position and playback back when the browser cancels a drag, playing=%s',
  async (wasPlaying) => {
    await show()
    clickChart(start + 200)
    if (wasPlaying) click('play timelapse')
    await settle()
    const touch = { pointerType: 'touch', pointerId: 7 }
    chart()?.dispatchEvent(pointer('pointerdown', { ...touch, clientX: px(start + 200) }))
    window.dispatchEvent(pointer('pointermove', { ...touch, clientX: px(start + 3_600) }))
    flushSync()
    expect(position()).toBe(3_600)

    window.dispatchEvent(pointer('pointercancel', touch))
    await settle()
    expect(position()).toBe(200)
    expect(paused()).toBe(!wasPlaying)
    expect(museum.embed.state).toMatchObject({
      time: (start + 200) * 1_000,
      playing: wasPlaying,
      scrubbing: false,
    })
  },
)

it('seeks from a click on the graph, and ignores what the museum said before it heard', async () => {
  await show()
  click('play timelapse')
  await settle()
  await play(20)
  // On its way when the viewer clicks.
  museum.play(10)
  clickChart(start + 3_000)
  await settle()

  expect(position()).toBe(3_000)
  expect(paused()).toBe(true)
  expect(museum.embed.state).toMatchObject({ time: (start + 3_000) * 1_000, playing: false })
})

it('moves the graph’s playhead while playing', async () => {
  await show()
  click('play timelapse')
  await settle()
  // 1× is an hour every 350 ms.
  await play(175)
  expect(position()).toBeCloseTo(1_800, -1)
  expect(playheadX()).toBeCloseTo(px(start + position()), 5)

  click('pause timelapse')
  await settle()
  await play(1_000)
  expect(position()).toBeCloseTo(1_800, -1)
})

it('runs on to now past the museum’s newest picture, whose time it keeps showing', async () => {
  await show()
  const newest = shownTime()
  click('play timelapse')
  await settle()
  expect(shownTime()).not.toBe(newest)

  await play(5_000)
  // The museum would start over; it is held on its newest picture instead.
  expect(museum.embed.state).toMatchObject({ playing: false, time: museum.range[1] })
  expect(position()).toBeGreaterThanOrEqual(5_400)
  expect(position()).toBeLessThan(7_200)
  expect(shownTime()).toBe(newest)

  await vi.advanceTimersByTimeAsync(1_000)
  flushSync()
  expect(position()).toBeGreaterThanOrEqual(7_200)
  expect(paused()).toBe(true)
  expect(shownTime()).toBe(newest)

  click('play timelapse')
  await settle()
  expect(position()).toBe(0)
})

it('follows play and pause on the map itself', async () => {
  await show()
  clickChart(start + 200)
  await settle()
  museum.press()
  await settle()
  expect(paused()).toBe(false)
  await play(35)
  expect(position()).toBeCloseTo(560, -1)
  museum.press()
  await settle()
  expect(paused()).toBe(true)
})

it('plays again from the start when the map is pressed after the end', async () => {
  fixture.app.manifest = manifest({
    season: 0,
    templates: [{ ...template, finished: true, finishedAt: millis((start + 3_600) * 1_000) }],
  })
  await show()
  click('play timelapse')
  await settle()
  await play(5_000)
  expect(position()).toBe(3_600)
  expect(paused()).toBe(true)

  museum.press()
  await settle()
  await play(35)
  expect(paused()).toBe(false)
  expect(position()).toBeCloseTo(360, -1)
})

it('keeps the newest picture for a template the museum hasn’t caught up with', async () => {
  museum.range = [(start - DAY_SECONDS) * 1_000, (start - 600) * 1_000]
  await show()
  museum.press()
  await settle()
  await settle()
  expect(paused()).toBe(false)
  expect(museum.embed.state).toMatchObject({ playing: false, time: museum.range[1] })
  // Pressed again while the playhead runs on, it pauses.
  museum.press()
  await settle()
  await settle()
  expect(paused()).toBe(true)
  expect(museum.embed.state).toMatchObject({ playing: false, time: museum.range[1] })
})

const graphEnd = () =>
  Number(document.querySelector('[data-handle="tail"]')?.getAttribute('aria-valuemax'))
const frozen = {
  ...template,
  timelapseFrozen: true,
  timelapseFrozenAt: millis((start + 3_600) * 1_000),
}

it('ends a frozen timelapse where it was frozen, while the graph runs on', async () => {
  fixture.app.manifest = manifest({ season: 0, templates: [frozen] })
  await show()
  expect(museum.sent('span')).toEqual([
    { type: 'span', start: start * 1_000, end: (start + 3_600) * 1_000 },
  ])
  expect(position()).toBe(3_600)
  expect(graphEnd()).toBe(start + 7_200)
  // The graph shows where the timelapse stops, so it can be dragged from there.
  expect(playheadX()).toBeCloseTo(px(start + 3_600), 5)

  clickChart(start + 1_000)
  expect(position()).toBe(1_000)
  clickChart(start + 6_000)
  expect(position()).toBe(3_600)
  chart()?.dispatchEvent(pointer('pointerdown', { clientX: px(start + 3_600) }))
  window.dispatchEvent(pointer('pointermove', { clientX: px(start + 7_000) }))
  flushSync()
  expect(position()).toBe(3_600)
  window.dispatchEvent(pointer('pointermove', { clientX: px(start + 1_800) }))
  window.dispatchEvent(pointer('pointerup', { clientX: px(start + 1_800) }))
  await settle()
  expect(position()).toBe(1_800)
  expect(museum.embed.state).toMatchObject({ time: (start + 1_800) * 1_000, playing: false })
})

it('stands on the freeze when progress counts from after it, even when played', async () => {
  fixture.app.manifest = manifest({
    season: 0,
    templates: [{ ...frozen, progressWindow: { start: seconds(start + 5_000), end: null } }],
  })
  await show()
  const still = { playing: false, time: (start + 3_600) * 1_000 }
  expect(museum.embed.state).toMatchObject(still)
  click('play timelapse')
  await settle()
  expect(museum.embed.state).toMatchObject(still)
  expect(paused()).toBe(true)
})

it('runs a frozen template’s graph on without a museum too', async () => {
  fixture.app.manifest = manifest({ season: 1, templates: [frozen] })
  await show()
  expect(document.querySelector('iframe')).toBeNull()
  expect(graphEnd()).toBe(start + 7_200)
})

it('ends a finished timelapse at its finish', async () => {
  fixture.app.manifest = manifest({
    season: 0,
    templates: [
      {
        ...template,
        finished: true,
        timelapseFrozen: true,
        finishedAt: millis((start + 3_600) * 1_000),
      },
    ],
  })
  await show()
  expect(museum.sent('span')).toEqual([
    { type: 'span', start: start * 1_000, end: (start + 3_600) * 1_000 },
  ])
  click('play timelapse')
  await settle()
  await play(10_000)
  expect(position()).toBe(3_600)
  expect(paused()).toBe(true)
})

it('starts at the first imported snapshot', async () => {
  fixture.api.getArchiveHistory.mockResolvedValue({
    source: 'eralyon',
    basis: { versionId: template.version, total: 1 },
    samples: [{ at: start - 3_600, snapshotId: 1, correct: 0, mismatched: 0, total: 1 }],
    frames: [],
  })
  await show()
  expect(museum.sent('span')).toEqual([{ type: 'span', start: (start - 3_600) * 1_000 }])
  expect(
    Number(document.querySelector('[data-handle="head"]')?.getAttribute('aria-valuemin')),
  ).toBe(start - 3_600)
})

it('opens on both places of a template that moved nearby', async () => {
  fixture.api.getArchiveHistory.mockResolvedValue({
    source: 'eralyon',
    basis: null,
    samples: [],
    frames: [],
    areas: [{ minX: 1_035_000, minY: 704_000, maxX: 1_035_160, maxY: 704_090 }],
  })
  await show()
  expect(museum.sent('fit').at(-1)).toMatchObject({ x: [1_035_000, 1_037_160] })
})

it('keeps a paused viewer’s place when the progress window ends', async () => {
  fixture.app.manifest = manifest({
    season: 0,
    templates: [{ ...template, progressWindow: { start: null, end: seconds(start + 7_800) } }],
  })
  await show()
  clickChart(start + 200)
  await vi.advanceTimersByTimeAsync(660_000)
  flushSync()
  expect(museum.sent('span').at(-1)).toEqual({
    type: 'span',
    start: start * 1_000,
    end: (start + 7_799) * 1_000,
  })
  expect(museum.embed.state).toMatchObject({ time: (start + 200) * 1_000, playing: false })
  expect(position()).toBe(200)
})

const press = (label: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === label,
  )
  if (found === undefined) throw new Error(`no ${label} button`)
  found.click()
  flushSync()
}

it('plays the whole history in ten seconds from its preset, and remembers the speed', async () => {
  vi.setSystemTime((start + 604_800) * 1_000)
  museum.range = [start * 1_000, (start + 604_800) * 1_000]
  await show()
  press('10 s')
  expect(localStorage.getItem(STORAGE_KEYS.timelapseSpeed)).toBe('5.9')
  click('play timelapse')
  await settle()
  await play(9_800)
  expect(position()).toBeLessThan(604_800)
  await play(200)
  expect(paused()).toBe(true)
})

it('keeps a typed speed and ignores what is no speed', async () => {
  await show()
  const field = document.querySelector<HTMLInputElement>('input[aria-label="playback speed"]')
  for (const value of ['40', '', '0', '-3']) {
    if (field === null) throw new Error('no speed field')
    field.value = value
    field.dispatchEvent(new Event('change', { bubbles: true }))
    flushSync()
  }
  expect(field?.value).toBe('40')
  // An hour every 350 ms, 40 times over, in milliseconds.
  expect(museum.sent('speed').at(-1)?.speed).toBeCloseTo((40 * 3_600_000) / 0.35, 3)
})

it('seeks from the timeline’s slider, across the whole period', async () => {
  vi.setSystemTime((start + 604_800) * 1_000)
  await show()
  const slider = document.querySelector<HTMLInputElement>('input[aria-label="timelapse position"]')
  if (slider === null) throw new Error('no slider')
  const move = (step: number) => {
    slider.value = String(step)
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
  }
  move(0)
  expect(position()).toBe(0)
  move(1)
  expect(position()).toBe(605)
  move(Number(slider.max))
  expect(position()).toBe(604_800)
})

it('lays the template over the map once the viewer asks for it', async () => {
  await show()
  expect(fixture.api.getChunk).not.toHaveBeenCalled()
  const slider = document.querySelector<HTMLInputElement>(
    'input[aria-label="template overlay opacity"]',
  )
  if (slider === null) throw new Error('no overlay slider')
  slider.value = '0.5'
  slider.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  await settle()
  expect(museum.sent('overlay-opacity').at(-1)).toMatchObject({ opacity: 0.5 })
  expect(museum.sent('overlay').at(-1)?.images).toEqual([
    { x: 1_037_000, y: 704_000, png: expect.any(Blob) },
  ])
})

it('follows the dashboard’s theme', async () => {
  await show()
  expect(museum.sent('theme')).toEqual([{ type: 'theme', theme: 'auto' }])
  document.documentElement.dataset.theme = THEMES.dark
  await settle()
  expect(museum.sent('theme').at(-1)).toEqual({ type: 'theme', theme: 'night' })
  delete document.documentElement.dataset.theme
})

it('says when the museum can’t be reached, keeps the graph, and tries again', async () => {
  museum.reachable = false
  vi.spyOn(HTMLIFrameElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 0,
    bottom: 400,
  } as DOMRect)
  await show()
  await vi.advanceTimersByTimeAsync(20_000)
  flushSync()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not load')
  expect(document.querySelector('iframe')).toBeNull()
  expect(chart()).not.toBeNull()
  // Nothing to seek, so a click does nothing.
  clickChart(start + 200)
  expect(playheadX()).toBeNull()

  museum.reachable = true
  press('Try again')
  for (let turn = 0; turn < 3; turn += 1) await settle()
  expect(document.querySelector('[role="alert"]')).toBeNull()
  clickChart(start + 200)
  expect(position()).toBe(200)
})

it('says so when the browser can’t draw the map', async () => {
  await show()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  museum.embed.post({ type: 'error', code: 'player', message: 'no graphics' })
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('WebGL')
  expect(document.querySelector('[role="alert"] button')).toBeNull()
})

it.each([
  ['another season', { season: 1 }, server],
  ['an event server', { season: 0 }, { ...server, capture: 1 as const }],
])('shows the graph without a timelapse on %s', async (_name, season, info) => {
  fixture.app = appState({ server: info, manifest: manifest({ ...season, templates: [template] }) })
  await show()
  expect(document.querySelector('iframe')).toBeNull()
  expect(document.querySelector('[aria-label="play timelapse"]')).toBeNull()
  clickChart(start + 200)
  expect(playheadX()).toBeNull()
})

it('leaves nothing listening after the viewer goes to another page', async () => {
  await show()
  click('play timelapse')
  await settle()
  if (mounted) await unmount(mounted)
  mounted = null
  const { messages } = museum.embed
  messages.length = 0
  await play(100)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(messages).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})
