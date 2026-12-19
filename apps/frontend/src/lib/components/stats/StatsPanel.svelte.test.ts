// @vitest-environment happy-dom

import type { Progress, ProgressSample, TemplateHistoryReads } from '@caelestis/shared'
import {
  DAY_SECONDS,
  millis,
  readScopeHistory,
  seconds,
  type Template,
  type TemplateStatus,
} from '@caelestis/shared'
import type { PainterHistorySource } from '@caelestis/ui/progress-history'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppState } from '#lib/state/app.svelte.js'
import { appState, manifest, template } from '../../../tests/fixtures'

const client = vi.hoisted(() => ({
  getContributions: vi.fn(),
  getHistory: vi.fn(),
  getScopeProgressHistory: vi.fn(),
  getLeaderboard: vi.fn(),
  getPainterHistory: vi.fn(),
  getPainterTotals: vi.fn(),
}))
/** Each template's history; the mocked scope read sums them as the server does. */
const templateHistory = {
  archive: vi.fn<TemplateHistoryReads['archive']>(),
  samples:
    vi.fn<
      (id: string, from: number, to: number, notBefore?: number) => Promise<ProgressSample[]>
    >(),
}
vi.mock('#lib/api/client.js', () => client)
const fixture = vi.hoisted(() => ({
  app: null as unknown as AppState,
  chart: null as null | {
    samples: readonly ProgressSample[]
    from: number
    to: number
    painterHistories: readonly PainterHistorySource[]
  },
}))
vi.mock('#lib/state/app.svelte.js', async (original) => ({
  ...(await original<typeof import('#lib/state/app.svelte.js')>()),
  useApp: () => fixture.app,
}))
vi.mock('./ProgressPaceChart.svelte', () => ({
  default: (_anchor: unknown, props: NonNullable<typeof fixture.chart>) => {
    fixture.chart = props
  },
  CHART_HEIGHT: 240,
}))

import StatsPanel from './StatsPanel.svelte'

const start = 1_800_000_000
const progress: Progress = { completed: 1, mismatched: 0, unpainted: 3, known: 4, total: 4 }
const live = (id: string): Template =>
  template({ id, createdAt: millis(start * 1_000), version: `${id}-v1` })
const subscribeDashboard = vi.fn<AppState['subscribeDashboard']>()

let mounted: ReturnType<typeof mount> | null = null

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((start + 7_200) * 1_000)
  localStorage.clear()
  fixture.chart = null
  templateHistory.archive.mockReset().mockResolvedValue({ basis: null, samples: [] })
  templateHistory.samples.mockReset().mockResolvedValue([])
  client.getScopeProgressHistory
    .mockReset()
    .mockImplementation((templates: readonly Template[], range: { from: number; to: number }) =>
      readScopeHistory(
        templates,
        {
          archive: templateHistory.archive,
          progress:
            ({ id }, notBefore) =>
            (from, to) =>
              templateHistory.samples(id, from, to, notBefore),
        },
        range,
        { concurrency: 4 },
      ),
    )
  client.getHistory.mockReset().mockResolvedValue({
    buckets: [
      {
        templateId: 'a',
        resolution: 60,
        bucketStart: seconds(start + 7_140),
        placed: 3,
        correct: 3,
        repairs: 0,
      },
    ],
  })
  client.getPainterTotals.mockReset().mockResolvedValue({ painters: [] })
  client.getPainterHistory.mockReset().mockResolvedValue({ buckets: [] })
  fixture.app = appState()
  // Streamed dashboards are the path these tests pin; the subscription itself is AppState's.
  fixture.app.live = true
  subscribeDashboard.mockReset().mockReturnValue(() => undefined)
  fixture.app.subscribeDashboard = subscribeDashboard
})

afterEach(() => {
  if (mounted !== null) unmount(mounted)
  mounted = null
  vi.useRealTimers()
})

const render = (
  templates: readonly Template[],
  captureRange: { from: number; to: number } | null = { from: start, to: start + 7_000 },
  captureFailed = false,
) => {
  const props = $state({ templates, progress, captureRange, captureFailed })
  mounted = mount(StatsPanel, { target: document.body, props })
  return props
}

it('reads no history again when a live status changes the progress', async () => {
  const props = render([live('a'), live('b')])
  await vi.advanceTimersByTimeAsync(0)
  const reads = [client.getHistory, client.getScopeProgressHistory, client.getPainterTotals]
  const before = reads.map((read) => read.mock.calls.length)
  // Every history was read once already, so an unchanged count means none was read again.
  for (const count of before) expect(count).toBeGreaterThan(0)

  props.progress = { ...progress, completed: 2 }
  flushSync()
  await vi.advanceTimersByTimeAsync(0)

  expect(reads.map((read) => read.mock.calls.length)).toEqual(before)
  expect(subscribeDashboard).toHaveBeenCalledTimes(1)
})

it('sends a valid range when a progress window opens after the history cutoff', async () => {
  // Mid-step, so the read's end rounds down to the step's start.
  vi.setSystemTime((start + 7_300) * 1_000)
  render([{ ...live('a'), progressWindow: { start: seconds(start + 7_360), end: null } }])
  await vi.advanceTimersByTimeAsync(0)

  const [, range] = client.getScopeProgressHistory.mock.calls.at(-1) ?? []
  expect(range).toEqual({ from: start + 7_200, to: start + 7_201 })
  expect(templateHistory.archive).toHaveBeenCalled()
})

it('asks the painter picker for totals from the same start as the history it charts', async () => {
  // A first capture partway through a bucket: the history reads begin at the scope's day.
  render([live('a')], { from: start + 90, to: start + 7_000 })
  await vi.advanceTimersByTimeAsync(0)
  const historyFrom = client.getHistory.mock.calls[0]?.[1]
  expect(historyFrom).toBeLessThanOrEqual(start + 90)
  expect(client.getPainterTotals.mock.calls[0]?.[1]).toBe(historyFrom)
})

it('reads no progress history for an empty scope', async () => {
  render([])
  await vi.advanceTimersByTimeAsync(0)

  expect(client.getScopeProgressHistory).not.toHaveBeenCalled()
})

it('asks only for the newest buckets on each chart tick', async () => {
  render([live('a')])
  await vi.advanceTimersByTimeAsync(0)
  const [, lifetimeFrom] = client.getHistory.mock.calls[0] ?? []

  await vi.advanceTimersByTimeAsync(15_000)

  const [, from, , options] = client.getHistory.mock.calls.at(-1) ?? []
  // A tail read: past the lifetime start, yet early enough to reread the newest bucket held.
  expect(from).toBeGreaterThan(lifetimeFrom)
  expect(from).toBeLessThanOrEqual(start + 7_140)
  // On the full read's 60 s grid.
  expect(options).toEqual({ maxResolution: 60 })
})

it('caps imported and native observations while displaying the capture range', async () => {
  const from = seconds(start + 1_000)
  const to = seconds(start + 5_000)
  const artwork = { ...live('a'), progressWindow: { start: from, end: to } }
  const sample = (at: number) => ({ at: seconds(at), correct: 1, mismatched: 0, total: 4 })
  templateHistory.archive.mockResolvedValue({
    basis: { versionId: artwork.version, total: 4 },
    samples: [start, from, to].map((at) => ({ ...sample(at), snapshotId: at })),
  })
  templateHistory.samples.mockResolvedValue([sample(start + 2_000)])
  const captureRange = { from: start + 1_500, to: start + 3_000 }
  render([artwork], captureRange)
  await vi.advanceTimersByTimeAsync(0)
  flushSync()

  expect(templateHistory.samples).toHaveBeenCalledWith('a', from, to, from)
  expect(fixture.chart).toMatchObject(captureRange)
  expect(fixture.chart?.samples.map(({ at, correct }) => [at, correct])).toEqual([
    [from, 1],
    [start + 2_000, 1],
    [to, null],
  ])
})

it('excludes a capped sibling’s placements from painter pace', async () => {
  const painter = { wplaceUserId: 123, displayName: 'Painter' }
  client.getPainterTotals.mockResolvedValue({
    painters: [{ ...painter, placed: 4, correct: 4, repairs: 0 }],
  })
  client.getPainterHistory.mockResolvedValue({
    buckets: ['a', 'b'].map((templateId) => ({
      ...painter,
      templateId,
      resolution: 60,
      bucketStart: seconds(start + 7_140),
      placed: 2,
      correct: 2,
      repairs: 0,
    })),
  })
  render([
    { ...live('a'), progressWindow: { start: null, end: seconds(start + 5_000) } },
    live('b'),
  ])
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  const histories = fixture.chart?.painterHistories ?? []
  expect(histories.length).toBeGreaterThan(0)
  for (const { history } of histories)
    expect(history.buckets.map(({ templateId }) => templateId)).toEqual(['b'])
})

it('does not append current counts to the recorded chart, even for active siblings', async () => {
  const a = { ...live('a'), progressWindow: { start: null, end: seconds(start + 5_000) } }
  const b = live('b')
  fixture.app.manifest = manifest({ templates: [a, b] })
  fixture.app.statuses = new Map([
    ['a', { templateId: 'a', correct: 2, wrong: 0, blank: 2, total: 4 } as TemplateStatus],
    ['b', { templateId: 'b', correct: 3, wrong: 1, blank: 0, total: 4 } as TemplateStatus],
  ])
  render([a, b])
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  expect(fixture.chart?.samples).toEqual([])
})

it('chooses default painters from placements inside each template window', async () => {
  const cutoff = seconds(start + 5_000)
  const painter = (wplaceUserId: number, placed: number) => ({
    wplaceUserId,
    displayName: `Painter ${wplaceUserId}`,
    placed,
    correct: placed,
    repairs: 0,
  })
  client.getPainterTotals.mockImplementation(async (_ids, _from, _to, options) => ({
    painters: options?.windows?.some(
      ({ id, end }: { id: string; end: number }) => id === 'a' && end === cutoff,
    )
      ? [painter(6, 7), painter(7, 2)]
      : [...[1, 2, 3, 4, 5].map((id) => painter(id, 100)), painter(6, 7)],
  }))
  render([{ ...live('a'), progressWindow: { start: null, end: cutoff } }, live('b')])
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  expect(client.getPainterTotals).toHaveBeenCalledOnce()
  // Ranked from the history reads' day start through the plotted captures, not through now.
  const day = Math.floor(start / DAY_SECONDS) * DAY_SECONDS
  expect(client.getPainterTotals).toHaveBeenCalledWith(['a', 'b'], day, start + 7_001, {
    limit: 500,
    windows: [{ id: 'a', start: null, end: cutoff }],
  })
  expect(client.getPainterHistory.mock.lastCall?.[1]).toEqual([6, 7])
})

it('draws recorded progress over its own range when the captures could not load', async () => {
  templateHistory.samples.mockResolvedValue([
    { at: seconds(start + 2_000), correct: 1, mismatched: 0, total: 4 },
  ])
  render([live('a')], null, true)
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  expect(document.body.textContent).not.toContain('No tile snapshots yet.')
  // The progress range: from the creation day to now.
  expect(fixture.chart).toMatchObject({
    from: Math.floor(start / DAY_SECONDS) * DAY_SECONDS,
    to: start + 7_201,
  })
  expect(fixture.chart?.samples.map(({ at }) => at)).toEqual([start + 2_000])
})

it('reads a large folder’s progress in one request, again only when the history step ends', async () => {
  const folder = Array.from({ length: 181 }, (_, index) => live(`t${index}`))
  render(folder)
  await vi.advanceTimersByTimeAsync(0)
  expect(client.getScopeProgressHistory).toHaveBeenCalledOnce()
  expect(client.getScopeProgressHistory.mock.calls[0]?.[0]).toHaveLength(181)

  // The panel's clock ticks every 15 s; only a new five-minute step reads again.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(client.getScopeProgressHistory).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(client.getScopeProgressHistory).toHaveBeenCalledTimes(2)
})

it('says when the progress history could not load', async () => {
  client.getScopeProgressHistory.mockRejectedValue(new Error('server unavailable'))
  render([live('a')])
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  expect(document.body.textContent).toContain('Progress history could not load.')
})
