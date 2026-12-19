import type { BucketBlock, Entry, Location, PlaceKind, RootIndex, SplitBlock } from './format.ts'
import { normalize } from './normalize.ts'

export type { PlaceKind }

/** A place a query found. */
export type Place = {
  /** The GeoNames id. */
  id: number
  name: string
  /** The name the query matched, when it isn't `name`: "Cologne" for Köln. */
  alias?: string
  /** The first-level division it is in, such as a state or province. */
  region?: string
  /** The country it is in, named in the search's locale; absent for a country. */
  country?: string
  kind: PlaceKind
  lat: number
  lng: number
}

export type SearchOptions = {
  /** How many places to return, at most 20. */
  limit?: number
  /** Rejects the search with the signal's reason once aborted. */
  signal?: AbortSignal
}

/**
 * Finds the places whose name, or a later word of it, starts with the query, best first; case
 * and diacritics don't matter. An empty query finds nothing.
 */
export type PlaceSearch = (query: string, options?: SearchOptions) => Promise<Place[]>

const DEFAULT_LIMIT = 8

/**
 * A search over the place index at `baseUrl` (`https://cdn.wplace.museum/places/`, or
 * `/cdn/places/` through the dev server's proxy). It fetches `index.json` on the first query,
 * then at most two byte ranges per query, and keeps every range it fetched: typing on within
 * the same bucket costs no request.
 *
 * Aborting a search rejects it at once, but lets its downloads finish into the cache, since the
 * next keystroke usually needs them.
 */
export function createPlaceSearch(
  baseUrl: string,
  { locale }: { locale?: string } = {},
): PlaceSearch {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  let root: Promise<RootIndex> | undefined
  const blocks = new Map<string, Promise<unknown>>()

  function index(): Promise<RootIndex> {
    if (!root) {
      root = fetch(`${base}index.json`).then((response) => {
        if (!response.ok) throw new Error(`The place index answered HTTP ${response.status}`)
        return response.json()
      })
      root.catch(() => (root = undefined))
    }
    return root
  }

  function block<T extends SplitBlock | BucketBlock>(
    { packs }: RootIndex,
    [pack, offset, length]: Location,
  ): Promise<T> {
    const key = `${pack}:${offset}`
    let cached = blocks.get(key)
    if (!cached) {
      cached = fetchBlock(`${base}${packs[pack]}`, offset, length)
      blocks.set(key, cached)
      cached.catch(() => blocks.delete(key))
    }
    return cached as Promise<T>
  }

  function place([, id, name, alias, region, country, kind, lat, lng]: Entry): Place {
    return {
      id,
      name,
      alias: alias || undefined,
      region: region || undefined,
      country: kind === 'country' ? undefined : countries.of(country),
      kind,
      lat,
      lng,
    }
  }

  async function find(key: string, limit: number): Promise<Place[]> {
    const root = await index()
    const chars = Array.from(key)
    // The deepest split node on the query's path; the root node "" always exists.
    let depth = chars.length
    while (!Object.hasOwn(root.nodes, chars.slice(0, depth).join(''))) depth--
    const node = await block<SplitBlock>(root, root.nodes[chars.slice(0, depth).join('')])
    if (depth === chars.length) return node.top.slice(0, limit).map(place)

    const next = codePoint(chars[depth])
    const bucket = node.buckets.find(
      ([first, last]) => codePoint(first) <= next && next <= codePoint(last),
    )
    if (!bucket) return []
    const [, , ...location] = bucket
    const found = new Map<number, Place>()
    for (const entry of await block<BucketBlock>(root, location)) {
      if (found.size === limit) break
      if (entry[0].startsWith(key) && !found.has(entry[1])) found.set(entry[1], place(entry))
    }
    return [...found.values()]
  }

  return (query, { limit = DEFAULT_LIMIT, signal } = {}) => {
    const key = normalize(query)
    return untilAborted(key ? find(key, limit) : Promise.resolve([]), signal)
  }
}

async function fetchBlock(url: string, offset: number, length: number): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Range: `bytes=${offset}-${offset + length - 1}` },
  })
  // A 200 would be the whole pack, tens of megabytes: the server ignored the range.
  if (response.status !== 206 || !response.body) {
    throw new Error(`The place index answered HTTP ${response.status} to a range of ${url}`)
  }
  return new Response(response.body.pipeThrough(new DecompressionStream('deflate-raw'))).json()
}

function codePoint(char: string): number {
  return char.codePointAt(0) ?? 0
}

/** `work`, or the signal's reason as soon as it aborts; `work` itself runs on. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
