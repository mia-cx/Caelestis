import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { build, type Rollup } from 'vite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type Check,
  checkStatus,
  MAX_CHECKS,
  MAX_WATCHES,
  type Orders,
  type Report,
  type Tiles,
  type WatchInput,
  watchStatus,
} from '../admin/watches.ts'
import type { Store } from './watches.ts'

/** What the recorder's own tests read and write (bins/archived/tests/museum.rs). */
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../../tools/wplace-archive/bins/archived/tests/fixtures/${name}.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  )
const ORDERS: Orders = fixture('museum-orders')
const REPORT: Report = fixture('museum-report')

let miniflare: Miniflare
let store: Store
let tests = 0

// The Durable Object as deployed, in workerd, each test with one of its own.
beforeAll(async () => {
  const bundled = (await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL('./watch-object.ts', import.meta.url)),
        formats: ['es'],
      },
      rolldownOptions: { external: ['cloudflare:workers'] },
    },
  })) as Rollup.RollupOutput[]
  const script = `${bundled[0].output[0].code}\nexport default { fetch: () => new Response() }`
  miniflare = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: '2026-08-25',
      durableObjects: { WATCHES: { className: 'Watches', useSQLite: true } },
    }),
  )
})
afterAll(() => miniflare.dispose())
beforeEach(async () => {
  const objects = await miniflare.getDurableObjectNamespace('WATCHES')
  store = objects.get(objects.idFromName(`test ${tests++}`)) as unknown as Store
})

const now = () => Math.floor(Date.now() / 1000)
const area: Tiles = { x: [10, 11], y: [20, 20] }
const watch = (change: Partial<WatchInput> = {}): WatchInput => ({
  ...area,
  name: 'Kyoto',
  every: 30,
  from: now() - 60,
  until: now() + 3600,
  ...change,
})
/** The recorder's report for `shard`, which follows nothing yet. */
const idle = (shard = 0, shards = 2): Report => ({
  ...REPORT,
  shard,
  shards,
  watches: [],
  checks: [],
})

describe('the watches', () => {
  it('reach the recorder at its next poll, as it reads them', async () => {
    const input = watch()
    await store.create(input)
    const { watches, checks } = await store.report(idle())
    const { id, revision, ...sent } = watches[0]
    const { name: _, ...asked } = input
    expect(sent).toEqual(asked)
    expect(Object.keys(watches[0]).sort()).toEqual(Object.keys(ORDERS.watches[0]).sort())
    expect({ revision, checks, id: typeof id }).toEqual({ revision: 1, checks: [], id: 'string' })
  })

  it('count as picked up once the shards report every tile of the latest edit', async () => {
    await store.create(watch())
    const [{ id }] = (await store.report(idle())).watches
    const follow = (shard: number, revision: number, tiles: number) =>
      store.report({ ...idle(shard), watches: [{ ...REPORT.watches[0], id, revision, tiles }] })
    const status = async () => {
      const { watches, recorder } = await store.board()
      return watchStatus(watches[0], now(), recorder?.shards)
    }

    expect(await status()).toBe('Waiting for the recorder')
    await follow(0, 1, 1)
    expect(await status()).toBe('Waiting for the recorder: 1 of 2 tiles')
    await follow(1, 1, 1)
    expect(await status()).toBe('Checking 2 tiles every 30 s')

    expect(await store.edit(id, watch({ every: 60 }))).toBe(true)
    expect(await status()).toBe('Waiting for the recorder')
  })

  it('leave the recorder once ended, and drop out when they never began', async () => {
    await store.create(watch())
    await store.create(watch({ from: now() + 600 }))
    const { watches } = await store.report(idle())
    expect(watches).toHaveLength(2)
    for (const { id } of watches) expect(await store.end(id)).toBe(true)

    expect((await store.report(idle())).watches).toEqual([])
    const kept = (await store.board()).watches
    expect(kept.map((left) => watchStatus(left, now()))).toEqual([
      'The recorder never picked it up',
    ])
    expect(await store.edit(kept[0].id, watch())).toBe(false)
  })

  it('stop at as many as the recorder reads', async () => {
    for (let n = 0; n < MAX_WATCHES; n++) expect(await store.create(watch())).toBe(true)
    expect(await store.create(watch())).toBe(false)
  })
})

describe('a check', () => {
  it('goes to each shard until it is done there, and shows what all of them found', async () => {
    await store.check({ x: [10, 11], y: [1023, 1024] })
    const [{ id }] = (await store.report(idle())).checks
    const found = { ...REPORT.checks[0], id, tiles: 2, looked: [2, 2], paces: [1, 0, 1] }
    const finish = (shard: number) =>
      store.report({ ...idle(shard), checks: [found as Report['checks'][0]] })
    const lines = async () => {
      const { checks, recorder } = await store.board()
      return checkStatus(checks[0] as Check, recorder?.shards)
    }

    expect(await lines()).toEqual(['Waiting for the recorder'])
    expect((await finish(0)).checks).toEqual([])
    expect((await store.report(idle(1))).checks).toEqual([{ id, x: [10, 11], y: [1023, 1024] }])
    expect(await lines()).toEqual(['Looking: 2 of 4 tiles'])
    await finish(1)
    expect(await lines()).toEqual([
      'Checked 4 tiles twice, a minute apart',
      'Nothing had changed since the last visit',
      '2 tiles changed in that minute: 2 pixels',
      'Now checking 2 every minute or faster, 2 less often',
    ])
  })

  it('shows its result for the tiles the recorder records', async () => {
    await store.check(area)
    await store.create(watch())
    const { watches, checks } = await store.report(idle(0, 1))
    const found = { ...REPORT.checks[0], id: checks[0].id, tiles: 1 }
    const followed = { ...REPORT.watches[0], id: watches[0].id, revision: 1, tiles: 1 }
    await store.report({ ...idle(0, 1), checks: [found], watches: [followed] })
    const board = await store.board()
    const shards = board.recorder?.shards
    expect(checkStatus(board.checks[0], shards)[0]).toBe(
      'Checked 1 of 2 tiles twice, a minute apart',
    )
    expect(watchStatus(board.watches[0], now(), shards)).toBe('Checking 1 of 2 tiles every 30 s')
  })

  it('is never dropped for a newer one before it is done', async () => {
    for (let n = 0; n < MAX_CHECKS; n++) expect(await store.check(area)).toBe(true)
    expect(await store.check(area)).toBe(false)
    const { checks } = await store.report(idle(0, 1))
    expect(checks).toHaveLength(MAX_CHECKS)

    const done = { ...REPORT.checks[0], id: checks[0].id }
    await store.report({ ...idle(0, 1), checks: [done] })
    expect(await store.check(area)).toBe(true)
    const kept = (await store.board()).checks.map(({ id }) => id)
    expect(kept).toEqual(expect.arrayContaining(checks.map(({ id }) => id)))
  })
})

it('shows the recorder by the shard quiet the longest', async () => {
  expect((await store.board()).recorder).toBeNull()
  await store.report(idle(0))
  await vi.waitFor(async () => {
    await store.report(idle(1))
    const { recorder } = await store.board()
    expect(recorder?.limits).toEqual(REPORT.limits)
    expect(recorder?.seen).toBeLessThan(now())
  }, 3000)
})
