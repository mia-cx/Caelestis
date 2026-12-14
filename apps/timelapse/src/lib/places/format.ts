/**
 * The place index's files, as `scripts/build-places.ts` writes them and `search.ts` reads them.
 * docs/places.md describes the layout.
 */

/** What a place is, from GeoNames' feature code and population. */
export type PlaceKind = 'country' | 'region' | 'city' | 'town' | 'village' | 'neighbourhood'

/** `length` bytes from byte `offset` of pack number `pack`: one deflate-raw compressed block. */
export type Location = [pack: number, offset: number, length: number]

/**
 * One name of one place. `key` is the normalised name, or the part of it from a later word on,
 * so "york" finds New York; `alias` is the name matched when it isn't the place's own, else
 * empty; `region` is its first-level division, empty when there is none or it has the place's
 * name; `country` is its ISO 3166-1 code, a country's own included.
 */
export type Entry = [
  key: string,
  id: number,
  name: string,
  alias: string,
  region: string,
  country: string,
  kind: PlaceKind,
  lat: number,
  lng: number,
]

/** A run of a split node's children, `first` to `last` (single characters), and where its block is. */
export type Bucket = [first: string, last: string, ...location: Location]

/**
 * The block of a node with too many entries to fetch whole: the best entry of each of its best
 * places, best first, and the buckets holding its children that aren't split themselves.
 */
export type SplitBlock = { top: Entry[]; buckets: Bucket[] }

/** A bucket's block: its entries, grouped by the child they continue with, best first in each. */
export type BucketBlock = Entry[]

/** `index.json`, the only file read before the first query. */
export type RootIndex = {
  format: 1
  /** The credit the GeoNames licence requires wherever results are shown. */
  attribution: string
  /** Pack file names, relative to the index. */
  packs: string[]
  /** Every split node's block, by its prefix; the root node is `""`. */
  nodes: Record<string, Location>
}
