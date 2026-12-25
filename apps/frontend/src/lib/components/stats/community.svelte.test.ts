// @vitest-environment happy-dom

import { DAY_SECONDS, millis, seconds } from '@caelestis/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '#lib/state/app.svelte.js'
import { appState, template } from '../../../tests/fixtures'

vi.mock('#lib/api/client.js', () => ({
  getHistory: async () => ({ buckets: [] }),
  getScopeProgressHistory: async () => ({
    archive: [],
    observed: [0, 3_600, 7_200].map((after) => ({
      at: today - 40_000 + after,
      correct: 1 + after / 3_600,
      mismatched: 1,
      total: 4,
    })),
    fullArchive: [],
  }),
  getPainterTotals: async () => ({ painters: [] }),
  getPainterHistory: async () => ({ buckets: [] }),
}))
const fixture = vi.hoisted(() => ({ app: null as unknown as AppState }))
vi.mock('#lib/state/app.svelte.js', async (original) => ({
  ...(await original<typeof import('#lib/state/app.svelte.js')>()),
  useApp: () => fixture.app,
}))

import StatsPanel from './StatsPanel.svelte'

type DashboardSnapshot = Parameters<Parameters<AppState['subscribeDashboard']>[1]>[0]

let mounted: ReturnType<typeof mount> | null = null
afterEach(async () => {
  if (mounted) await unmount(mounted)
  mounted = null
  vi.useRealTimers()
})

const today = Math.floor(Date.now() / 1_000 / DAY_SECONDS) * DAY_SECONDS

/** The day cells of the contributions calendar, by what they say. */
const painted = (count: number) =>
  document.querySelectorAll(`span[role="img"][title*=" ${count} "]`)

it('switches folder after its contributions have loaded', async () => {
  vi.useFakeTimers()
  let deliver: (snapshot: DashboardSnapshot) => void = () => {}
  fixture.app = appState()
  fixture.app.live = true
  fixture.app.subscribeDashboard = (_subscription, listener) => {
    deliver = listener
    return () => undefined
  }
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0)
    flushSync()
  }
  const answer = async (templateId: string, placed: number) => {
    const painter = { wplaceUserId: 7, displayName: 'Painter', placed, correct: placed, repairs: 0 }
    deliver({
      contributions: { days: [{ ...painter, templateId, day: seconds(today) }] },
      leaderboard: { entries: [{ ...painter, activeDays: 1, lastDay: seconds(today) }] },
    } as unknown as DashboardSnapshot)
    await settle()
  }
  const folder = (id: string) => [template({ id, createdAt: millis(today * 1_000) })]
  const props = $state({
    templates: folder('a'),
    progress: { completed: 1, mismatched: 0, unpainted: 3, known: 4, total: 4 },
    captureRange: { from: today - DAY_SECONDS, to: today },
  })
  mounted = mount(StatsPanel, { target: document.body, props })
  await settle()
  await answer('a', 31)
  expect(painted(31)).toHaveLength(1)
  expect(document.querySelector('td')).not.toBeNull()

  props.templates = folder('b')
  flushSync()
  await settle()
  // The last folder's numbers never stand in for the next one's.
  expect(painted(31)).toHaveLength(0)
  expect(document.querySelector('td')).toBeNull()

  await answer('b', 47)
  expect(painted(47)).toHaveLength(1)
})
