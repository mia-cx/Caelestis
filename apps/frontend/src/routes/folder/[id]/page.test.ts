// @vitest-environment happy-dom
import { millis, type Node, seconds, type Template, type TemplateStatus } from '@caelestis/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STORAGE_KEYS } from '#lib/deployment.js'
import type { AppState } from '#lib/state/app.svelte.js'
import { appState, manifest, template } from '../../../tests/fixtures'
import { FakeMuseum } from '../../../tests/museum'

const fixture = vi.hoisted(() => ({
  app: null as unknown as AppState,
  progress: vi.fn(),
  chunk: vi.fn(),
  stats: null as null | {
    scope: { templates: readonly Template[] }
    period?: { from: number; to: number }
    playhead: number | null
  },
}))
vi.mock('$app/state', () => ({ page: { params: { id: 'route' } } }))
vi.mock('#lib/state/app.svelte.js', async (original) => ({
  ...(await original<typeof import('#lib/state/app.svelte.js')>()),
  useApp: () => fixture.app,
}))
vi.mock('#lib/api/client.js', () => ({
  getScopeProgressHistory: fixture.progress,
  getArchiveHistory: async () => ({ frames: [] }),
  getChunk: fixture.chunk,
}))
// A Svelte 5 component is a function of its anchor and props; this only keeps the props.
vi.mock('#lib/components/stats/StatsPanel.svelte', () => ({
  default: (_anchor: unknown, props: NonNullable<typeof fixture.stats>) => {
    fixture.stats = props
  },
}))
vi.mock('#lib/components/TemplateCard.svelte', () => ({ default: () => undefined }))
vi.mock('#lib/components/FolderSection.svelte', () => ({ default: () => undefined }))

import Page from './+page.svelte'

const start = 1_800_000_000
const node = (id: string, parentId: string | null): Node => ({
  id,
  parentId,
  path: `/${id}`,
  name: id,
  createdAt: millis(start * 1_000),
})
const at = (id: string, nodeId: string, minX: number, minY: number, published = true) =>
  template({
    id,
    nodeId,
    published,
    bbox: { minX, minY, maxX: minX + 100, maxY: minY + 100 },
    createdAt: millis(start * 1_000),
  })
const top = at('top', 'route', 10_000, 10_000)
const nested = at('nested', 'child', 900_000, 600_000)
const draft = at('draft', 'child', 500_000, 500_000, false)

let mounted: ReturnType<typeof mount> | null = null
let museum: FakeMuseum

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((start + 7_200) * 1_000)
  localStorage.clear()
  const catalog = manifest({
    season: 0,
    nodes: [node('route', null), node('child', 'route')],
    templates: [top, nested, draft],
  })
  fixture.app = appState({ manifest: catalog })
  fixture.stats = null
  fixture.progress.mockReset().mockResolvedValue({ archive: [], observed: [], fullArchive: [] })
  fixture.chunk.mockReset().mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
  museum = new FakeMuseum([(start - 86_400) * 1_000, (start + 7_200) * 1_000])
})

afterEach(async () => {
  if (mounted) await unmount(mounted)
  mounted = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

const show = async () => {
  mounted = mount(Page, { target: document.body })
  // The history, the frame, its greeting and its first state each take a turn.
  for (let turn = 0; turn < 4; turn += 1) {
    flushSync()
    await vi.advanceTimersByTimeAsync(0)
  }
  flushSync()
}

it('opens on its largest group and lays out every published template, that group first', async () => {
  localStorage.setItem(STORAGE_KEYS.overlayAlpha, '1')
  const art = { totalPixels: 100, chunks: [{ tile: '900/600' as const, hash: 'nested' }] }
  fixture.app.manifest = manifest({
    season: 0,
    nodes: [node('route', null), node('child', 'route')],
    templates: [
      { ...top, chunks: [{ tile: '10/10', hash: 'top' }] },
      { ...nested, ...art },
      { ...draft, chunks: [{ tile: '500/500', hash: 'draft' }] },
    ],
  })
  await show()

  const [{ x, y } = { x: [], y: [] }] = museum.sent('fit')
  expect(x[0]).toBeLessThanOrEqual(900_000)
  expect(x[1]).toBeGreaterThanOrEqual(900_100)
  expect((x[1] ?? 0) - (x[0] ?? 0)).toBeLessThan(1_000)
  expect(y[0]).toBeGreaterThan(599_000)
  expect(fixture.chunk.mock.calls.map(([hash]) => hash)).toEqual(['nested', 'top'])
  expect(
    museum
      .sent('overlay')
      .at(-1)
      ?.images.map((image) => [image.x, image.y]),
  ).toEqual([
    [900_000, 600_000],
    [10_000, 10_000],
  ])
})

it('keeps its player and history when a live status rebuilds the folder', async () => {
  await show()
  const reads = fixture.progress.mock.calls.length
  const messages = museum.embed.messages.length
  const statsTemplates = fixture.stats?.scope.templates

  fixture.app.statuses = new Map([
    [top.id, { templateId: top.id, correct: 2, wrong: 0, blank: 2, total: 4 } as TemplateStatus],
  ])
  flushSync()
  await vi.advanceTimersByTimeAsync(0)

  expect(fixture.progress.mock.calls.length).toBe(reads)
  expect(museum.embed.messages.length).toBe(messages)
  // The stats panel reads history again for every new list it gets.
  expect(fixture.stats?.scope.templates).toBe(statsTemplates)
})

it('plays from the first to the last date its templates count over', async () => {
  const folderWindow = { start: seconds(start + 100), end: seconds(start + 4_000) }
  const otherWindow = { start: seconds(start + 300), end: seconds(start + 5_000) }
  fixture.app.manifest = manifest({
    season: 0,
    nodes: [{ ...node('route', null), progressWindow: folderWindow }, node('child', 'route')],
    templates: [top, { ...nested, progressWindow: otherWindow }],
  })
  await show()
  expect(fixture.stats?.scope.templates.find(({ id }) => id === top.id)?.progressWindow).toEqual(
    folderWindow,
  )
  expect(fixture.stats?.period).toEqual({
    from: start + 100,
    to: start + 4_999,
    running: false,
  })
  expect(museum.sent('span')).toEqual([
    { type: 'span', start: (start + 100) * 1_000, end: (start + 4_999) * 1_000 },
  ])
})
