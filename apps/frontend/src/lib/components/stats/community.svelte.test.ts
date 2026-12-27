// @vitest-environment happy-dom

import { DAY_SECONDS, millis, seconds } from '@caelestis/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '#lib/state/app.svelte.js'
import { historyPeriod } from '#lib/timelapse.js'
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

import { ProgressReads } from './progress-reads.svelte.js'
import StatsPanel from './StatsPanel.svelte'
import { StatsScope } from './stats-scope.svelte.js'

type DashboardSnapshot = Parameters<Parameters<AppState['subscribeDashboard']>[1]>[0]

let mounted: ReturnType<typeof mount> | null = null
let endPage: (() => void) | null = null
afterEach(async () => {
  if (mounted) await unmount(mounted)
  mounted = null
  endPage?.()
  endPage = null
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
  const folder = (id: string, days: number) => [
    template({ id, createdAt: millis((today - days * DAY_SECONDS) * 1_000) }),
  ]
  let templates = $state.raw(folder('a', 1))
  // The page owns the scope and its progress reads, and derives the graph's period from them.
  endPage = $effect.root(() => {
    const scope = new StatsScope(() => templates)
    const reads = new ProgressReads(scope)
    const period = $derived(
      reads.history === null
        ? undefined
        : historyPeriod(templates, reads.archiveSamples, scope.clock.now),
    )
    mounted = mount(StatsPanel, {
      target: document.body,
      props: {
        scope,
        reads,
        progress: { completed: 1, mismatched: 0, unpainted: 3, known: 4, total: 4 },
        get period() {
          return period
        },
      },
    })
  })
  await settle()
  await answer('a', 31)
  expect(painted(31)).toHaveLength(1)
  expect(document.querySelector('td')).not.toBeNull()
  expect(document.querySelector('svg[role="img"]')).not.toBeNull()

  // Its dates differ, so the graph's axis changes too.
  templates = folder('b', 9)
  flushSync()
  await settle()
  // The last folder's numbers never stand in for the next one's.
  expect(painted(31)).toHaveLength(0)
  expect(document.querySelector('td')).toBeNull()

  await answer('b', 47)
  expect(painted(47)).toHaveLength(1)
  expect(document.querySelector('svg[role="img"]')).not.toBeNull()
})
