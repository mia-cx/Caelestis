import { env } from 'cloudflare:workers'
import { error } from '@sveltejs/kit'
import type { Report, Tiles, WatchInput } from '../admin/watches.ts'
import { DAY } from '../admin/watches.ts'
import { WatchStore } from './watch-store.ts'

/** Wplace tiles along each side of the canvas. */
const CANVAS_TILES = 2048
const MAX_NAME = 80
/** What `vite dev` keeps watches in: it runs no Durable Objects. */
const kept = new Map<string, unknown>()

export type Store = Pick<WatchStore, keyof WatchStore>

/** The watches, as the Worker's routes reach them. */
export function watchStore(): Store {
  if (import.meta.env.DEV) {
    return new WatchStore({
      get: async <T>(key: string) => structuredClone(kept.get(key)) as T | undefined,
      put: async (key, value) => void kept.set(key, structuredClone(value)),
      delete: async (key) => kept.delete(key),
      list: async <T>({ prefix }: { prefix: string }) =>
        new Map([...structuredClone(kept)].filter(([key]) => key.startsWith(prefix))) as Map<
          string,
          T
        >,
    })
  }
  if (!env.WATCHES) error(404)
  return env.WATCHES.get(env.WATCHES.idFromName('watches'))
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const value = await request.json().catch(() => undefined)
  if (typeof value !== 'object' || value === null) error(400, 'Send JSON.')
  return value as Record<string, unknown>
}

const whole = (value: unknown, least: number, most: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most

function tiles({ x, y }: Record<string, unknown>): Tiles {
  const axis = (value: unknown): [number, number] => {
    if (Array.isArray(value) && value.length === 2) {
      const [first, last] = value
      if (whole(first, 0, CANVAS_TILES - 1) && whole(last, first, CANVAS_TILES - 1))
        return [first, last]
    }
    return error(400, 'Choose an area on the canvas.')
  }
  return { x: axis(x), y: axis(y) }
}

/** The area a request asks for, or a 400. */
export async function readTiles(request: Request): Promise<Tiles> {
  return tiles(await body(request))
}

/** The watch a request asks for, or a 400. The recorder holds it to its own limits. */
export async function readWatch(request: Request): Promise<WatchInput> {
  const asked = await body(request)
  const { name, every, from, until } = asked
  if (typeof name !== 'string' || name.length > MAX_NAME) error(400, 'Choose a shorter name.')
  if (!whole(every, 1, DAY)) error(400, 'Choose how often to check.')
  if (!whole(from, 0, Number.MAX_SAFE_INTEGER) || !whole(until, 0, Number.MAX_SAFE_INTEGER))
    error(400, 'Choose a start and an end.')
  if (until <= from || until * 1000 <= Date.now()) error(400, 'Choose an end in the future.')
  if (until - from < every) error(400, 'Choose an end at least one round after the start.')
  return { ...tiles(asked), name: name.trim(), every, from, until }
}

/** What the recorder reports, or a 400. It holds the token, so only its shape is checked. */
export async function readReport(request: Request): Promise<Report> {
  const report = await body(request)
  const { shard, shards, limits, watches, checks } = report
  const shaped = typeof limits === 'object' && Array.isArray(watches) && Array.isArray(checks)
  if (!whole(shards, 1, 1024) || !whole(shard, 0, shards - 1) || !limits || !shaped)
    error(400, 'Send a report.')
  return report as Report
}
