import {
  type Board,
  type Check,
  type CheckReport,
  DAY,
  type Limits,
  MAX_WATCHES,
  type Orders,
  type Report,
  type Tiles,
  type Watch,
  type WatchInput,
  type WatchReport,
} from '../admin/watches.ts'

/** The part of a Durable Object's storage the store uses. */
export type Storage = {
  get: <T>(key: string) => Promise<T | undefined>
  put: (key: string, value: unknown) => Promise<void>
  delete: (key: string) => Promise<boolean>
  list: <T>(options: { prefix: string }) => Promise<Map<string, T>>
}

/** Finished watches and checks kept to look back on, of each. */
const KEPT = 20

/** When a shard last asked for orders, and its limits. */
type Seen = { seen: number; limits: Limits }

/** The watches and checks asked for, and what the recorder makes of them. */
export class WatchStore {
  readonly #storage: Storage
  readonly #now: () => number

  /** `now` gives Unix seconds. */
  constructor(storage: Storage, now = () => Math.floor(Date.now() / 1000)) {
    this.#storage = storage
    this.#now = now
  }

  async board(): Promise<Board> {
    const [watches, checks, shards] = await Promise.all([
      this.#all<Watch>('watch:'),
      this.#all<Check>('check:'),
      this.#all<Seen>('recorder:'),
    ])
    // A shard gone for a day is one the recorder no longer runs with, unless all of them are.
    const recent = shards.filter(({ seen }) => seen > this.#now() - DAY)
    const [oldest] = (recent.length ? recent : shards).sort((a, b) => a.seen - b.seen)
    return {
      watches: watches.sort((a, b) => a.from - b.from),
      checks: checks.sort((a, b) => b.asked - a.asked),
      recorder: oldest ?? null,
    }
  }

  /** Adds a watch, or returns `false` when as many as the recorder reads are open. */
  async create(input: WatchInput): Promise<boolean> {
    const watches = await this.#all<Watch>('watch:')
    const finished = watches.filter(({ until }) => until <= this.#now())
    if (watches.length - finished.length >= MAX_WATCHES) return false
    finished.sort((a, b) => b.until - a.until)
    await this.#forget('watch:', finished)
    const id = crypto.randomUUID()
    const watch: Watch = { ...input, id, revision: 1, reports: {} }
    await this.#storage.put(`watch:${id}`, watch)
    return true
  }

  /** Changes a watch that hasn't finished; `false` when there is none. */
  async edit(id: string, input: WatchInput): Promise<boolean> {
    const watch = await this.#open(id)
    if (!watch) return false
    const edited: Watch = { ...watch, ...input, revision: watch.revision + 1 }
    await this.#storage.put(`watch:${id}`, edited)
    return true
  }

  /** Ends a running watch now, or drops one that hasn't begun; `false` when there is neither. */
  async end(id: string): Promise<boolean> {
    const watch = await this.#open(id)
    if (!watch) return false
    const now = this.#now()
    if (watch.from > now) await this.#storage.delete(`watch:${id}`)
    else await this.#storage.put(`watch:${id}`, { ...watch, until: now } satisfies Watch)
    return true
  }

  async check({ x, y }: Tiles): Promise<void> {
    const checks = await this.#all<Check>('check:')
    await this.#forget(
      'check:',
      checks.sort((a, b) => b.asked - a.asked),
    )
    const id = crypto.randomUUID()
    const check: Check = { x, y, id, asked: this.#now(), reports: {} }
    await this.#storage.put(`check:${id}`, check)
  }

  /** Takes in what a shard of the recorder reports, and gives it what to follow from now on. */
  async report({ shard, limits, watches: followed, checks: found }: Report): Promise<Orders> {
    const now = this.#now()
    await this.#storage.put(`recorder:${shard}`, { seen: now, limits } satisfies Seen)
    const watches = await this.#all<Watch>('watch:')
    const checks = await this.#all<Check>('check:')
    await this.#note('watch:', watches, shard, followed)
    await this.#note('check:', checks, shard, found)
    return {
      watches: watches
        .filter(({ until }) => until > now)
        .map(({ id, revision, x, y, every, from, until }) => ({
          id,
          revision,
          x,
          y,
          every,
          from,
          until,
        })),
      checks: checks
        .filter(({ reports }) => !reports[shard]?.done)
        .sort((a, b) => a.asked - b.asked)
        .map(({ id, x, y }) => ({ id, x, y })),
    }
  }

  /** Keeps a shard's `reports` with what they are about, writing only news. */
  async #note<T extends WatchReport | CheckReport>(
    prefix: string,
    items: { id: string; reports: Record<string, T> }[],
    shard: number,
    reports: T[],
  ) {
    for (const report of reports) {
      const item = items.find(({ id }) => id === report.id)
      if (!item || JSON.stringify(item.reports[shard]) === JSON.stringify(report)) continue
      item.reports[shard] = report
      await this.#storage.put(prefix + item.id, item)
    }
  }

  async #open(id: string): Promise<Watch | undefined> {
    const watch = await this.#storage.get<Watch>(`watch:${id}`)
    return watch && watch.until > this.#now() ? watch : undefined
  }

  async #all<T>(prefix: string): Promise<T[]> {
    return [...(await this.#storage.list<T>({ prefix })).values()]
  }

  /** Drops all but the first of `items`, making room for one more. */
  async #forget(prefix: string, items: { id: string }[]) {
    for (const { id } of items.slice(KEPT - 1)) await this.#storage.delete(prefix + id)
  }
}
