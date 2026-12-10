// @vitest-environment happy-dom
import {
  millis,
  type Node,
  planTimelapseTiles,
  seconds,
  type Template,
  type TemplateStatus,
  tileKey,
} from '@caelestis/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppState } from '#lib/state/app.svelte.js'
import { appState, manifest, template } from '../../../tests/fixtures'

const fixture = vi.hoisted(() => ({
  app: null as unknown as AppState,
  history: vi.fn(),
  archive: vi.fn(),
  stats: null as null | {
    onSeek?: (time: number) => void
    templates?: readonly Template[]
    captureRange?: { from: number; to: number } | null
  },
  viewer: null as null | { hashFor: (key: string) => string | undefined },
}))
vi.mock('$app/state', () => ({ page: { params: { id: 'route' } } }))
vi.mock('#lib/state/app.svelte.js', async (original) => ({
  ...(await original<typeof import('#lib/state/app.svelte.js')>()),
  useApp: () => fixture.app,
}))
vi.mock('#lib/api/client.js', () => ({
  getTileHistory: fixture.history,
  getArchiveHistory: fixture.archive,
}))
// A Svelte 5 component is a function of its anchor and props; these only keep the props.
vi.mock('#lib/components/stats/StatsPanel.svelte', () => ({
  default: (_anchor: unknown, props: NonNullable<typeof fixture.stats>) => {
    fixture.stats = props
  },
}))
vi.mock('#lib/components/TemplateViewer.svelte', () => ({
  default: (_anchor: unknown, props: NonNullable<typeof fixture.viewer>) => {
    fixture.viewer = props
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

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((start + 7_200) * 1_000)
  localStorage.clear()
  const catalog = manifest({
    nodes: [node('route', null), node('child', 'route')],
    templates: [top, nested, draft],
  })
  fixture.app = appState({ manifest: catalog })
  fixture.stats = null
  fixture.viewer = null
  fixture.history.mockReset().mockResolvedValue({
    frames: [0, 3_600].map((offset) => ({
      bucketStart: seconds(start + offset),
      hash: String(offset),
      reporters: 1,
    })),
  })
  fixture.archive.mockReset().mockResolvedValue({ frames: [] })
})

afterEach(async () => {
  if (mounted) await unmount(mounted)
  mounted = null
  vi.useRealTimers()
  document.body.replaceChildren()
})

const position = () =>
  Number(
    document.querySelector('[aria-label="timelapse position"]')?.getAttribute('data-playhead'),
  ) - start

it('plays every nested published template from its own capture tiles only', async () => {
  mounted = mount(Page, { target: document.body })
  flushSync()
  await vi.advanceTimersByTimeAsync(0)
  flushSync()

  const fetched = fixture.history.mock.calls.map(([x, y]) => tileKey({ x, y }))
  expect(fetched.toSorted()).toEqual(
    planTimelapseTiles([top.bbox, nested.bbox]).map(tileKey).toSorted(),
  )
  expect(fixture.history).toHaveBeenCalledWith(10, 10, 1, start, start + 7_201)
  expect(fixture.archive).toHaveBeenCalledWith('nested', nested.version, { x: 900, y: 600 })
  expect(fixture.archive.mock.calls.some(([id]) => id === 'draft')).toBe(false)

  expect(position()).toBe(7_200)
  fixture.stats?.onSeek?.(start + 3_600)
  flushSync()
  expect(position()).toBe(3_600)
})

it('reads no history again when a live status rebuilds the folder', async () => {
  mounted = mount(Page, { target: document.body })
  flushSync()
  await vi.advanceTimersByTimeAsync(0)
  const reads = fixture.history.mock.calls.length
  const statsTemplates = fixture.stats?.templates

  fixture.app.statuses = new Map([
    [top.id, { templateId: top.id, correct: 2, wrong: 0, blank: 2, total: 4 } as TemplateStatus],
  ])
  flushSync()
  await vi.advanceTimersByTimeAsync(0)

  expect(fixture.history.mock.calls.length).toBe(reads)
  // The stats panel reads history again for every new list it gets.
  expect(fixture.stats?.templates).toBe(statsTemplates)
})

it('inherits folder dates and takes the outer dates of templates on a shared tile', async () => {
  const folderWindow = { start: seconds(start + 100), end: seconds(start + 4_000) }
  const otherWindow = { start: seconds(start + 300), end: seconds(start + 5_000) }
  fixture.app.manifest = manifest({
    nodes: [{ ...node('route', null), progressWindow: folderWindow }, node('child', 'route')],
    templates: [
      top,
      { ...nested, bbox: top.bbox, progressWindow: otherWindow },
      { ...at('elsewhere', 'child', 500_000, 500_000), progressWindow: otherWindow },
    ],
  })
  fixture.archive.mockResolvedValue({
    frames: [
      { at: start + 99, hash: 'before-window', snapshotId: 1 },
      { at: start + 120, hash: 'first-capture', snapshotId: 2 },
    ],
  })
  mounted = mount(Page, { target: document.body })
  flushSync()
  await vi.advanceTimersByTimeAsync(0)
  flushSync()

  expect(fixture.history).toHaveBeenCalledWith(10, 10, 1, start + 100, start + 5_000)
  expect(fixture.history).toHaveBeenCalledWith(500, 500, 1, start + 300, start + 5_000)
  expect(fixture.stats?.templates?.find(({ id }) => id === top.id)?.progressWindow).toEqual(
    folderWindow,
  )
  expect(fixture.stats?.captureRange).toEqual({ from: start + 120, to: start + 3_600 })
  expect(position()).toBe(4_999)
  expect(document.querySelector('.badge-success')).toBeNull()
})

it('does not read a shared tile after all of its capturing templates end', async () => {
  fixture.app.manifest = manifest({
    nodes: [node('route', null), node('child', 'route')],
    templates: [
      { ...top, progressWindow: { start: null, end: seconds(start + 1_000) } },
      {
        ...nested,
        bbox: top.bbox,
        finishedAt: millis((start + 2_000) * 1_000),
        progressWindow: { start: null, end: seconds(start + 5_000) },
      },
      at('elsewhere', 'child', 500_000, 500_000),
    ],
  })
  mounted = mount(Page, { target: document.body })
  flushSync()
  await vi.advanceTimersByTimeAsync(0)
  expect(fixture.history).toHaveBeenCalledWith(10, 10, 1, start, start + 2_001)
})

it('plays a tile a template captured before it moved only within its current owner window', async () => {
  const shared = tileKey({ x: 10, y: 10 })
  const oldOnly = tileKey({ x: 700, y: 700 })
  const here = tileKey({ x: 500, y: 500 })
  // `moved` captures 500/500 now; its imported history was scored on 10/10, which `top` captures
  // now with a window that has closed, and on 700/700, which no template captures now.
  const moved = {
    ...at('moved', 'child', 500_000, 500_000),
    progressWindow: { start: null, end: seconds(start + 10_000) },
  }
  fixture.app = appState({
    manifest: manifest({
      nodes: [node('route', null), node('child', 'route')],
      templates: [{ ...top, progressWindow: { start: null, end: seconds(start + 1_000) } }, moved],
    }),
    canvas: [shared, oldOnly, here].map((tile) => ({
      tile,
      hash: `live:${tile}`,
      observedAt: millis(start * 1_000),
    })),
  })
  const imported: Record<string, { at: number; snapshotId: number; hash: string }[]> = {
    [shared]: [{ at: start - 3_600, snapshotId: 1, hash: 'shared' }],
    [oldOnly]: [{ at: start - 1_800, snapshotId: 2, hash: 'old' }],
  }
  fixture.archive.mockImplementation(
    async (id: string, _version: string, tile?: { x: number; y: number }) => ({
      source: 'eralyon',
      basis: null,
      samples: [],
      frames: id === moved.id && tile !== undefined ? (imported[tileKey(tile)] ?? []) : [],
      areas:
        id === moved.id
          ? [top.bbox, { minX: 700_000, minY: 700_000, maxX: 700_100, maxY: 700_100 }]
          : [],
    }),
  )
  mounted = mount(Page, { target: document.body })
  flushSync()
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  const hashFor = (key: string) => fixture.viewer?.hashFor(key)

  expect(fixture.history).toHaveBeenCalledWith(10, 10, 1, start, start + 1_000)
  expect(fixture.history.mock.calls.some(([x, y]) => x === 700 && y === 700)).toBe(false)
  expect([shared, oldOnly, here].map(hashFor)).toEqual([undefined, undefined, `live:${here}`])

  fixture.stats?.onSeek?.(start - 1_800)
  flushSync()
  expect([shared, oldOnly].map(hashFor)).toEqual(['archive:shared', 'archive:old'])

  fixture.stats?.onSeek?.(start + 3_600)
  flushSync()
  expect(hashFor(shared)).toBeUndefined()
  expect(hashFor(here)).toBe('3600')
})

it('plays a moved template import that predates its tile current owner window', async () => {
  const shared = tileKey({ x: 10, y: 10 })
  // `moved` captures 500/500 now; its import on 10/10 predates `top`, the tile's current owner.
  const moved = {
    ...at('moved', 'child', 500_000, 500_000),
    progressWindow: { start: seconds(start - 7_200), end: null },
  }
  fixture.app = appState({
    manifest: manifest({
      nodes: [node('route', null), node('child', 'route')],
      templates: [{ ...top, progressWindow: { start: seconds(start - 1_800), end: null } }, moved],
    }),
  })
  fixture.archive.mockImplementation(
    async (id: string, _version: string, tile?: { x: number; y: number }) => ({
      source: 'eralyon',
      basis: null,
      samples: [],
      frames:
        id === moved.id && tile !== undefined && tileKey(tile) === shared
          ? [{ at: start - 3_600, snapshotId: 1, hash: 'shared' }]
          : [],
      areas: id === moved.id ? [top.bbox] : [],
    }),
  )
  mounted = mount(Page, { target: document.body })
  flushSync()
  await vi.advanceTimersByTimeAsync(0)
  flushSync()

  expect(fixture.stats?.captureRange?.from).toBe(start - 3_600)
  fixture.stats?.onSeek?.(start - 3_600)
  flushSync()
  expect(position()).toBe(-3_600)
  expect(fixture.viewer?.hashFor(shared)).toBe('archive:shared')
})
