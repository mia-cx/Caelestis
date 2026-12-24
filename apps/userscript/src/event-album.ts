import { isRecord } from '@caelestis/shared'
import type { StickerRarity } from '@caelestis/ui/elements'
import { count } from './debug.js'
import { notifyListeners, type Stop } from './listeners.js'
import { observePageRequests, type RequestRoute } from './page-requests.js'
import { BACKEND_ORIGIN } from './wplace-raster.js'

/** The painter's own sticker album in Wplace's Christmas event, as Wplace's requests carry it. */
export interface Album {
  readonly userId: number
  /** How many of each sticker they hold that is in no album yet. */
  readonly stock: Readonly<Record<string, unknown>>
  /** The stickers in the album they are filling. */
  readonly placed: readonly unknown[]
}

/** Every sticker, from common to legendary, in Wplace's album order. */
const STICKERS: readonly (readonly [StickerRarity, readonly string[]])[] = [
  [
    'common',
    'ball bell cane sock cookie gift mug donut nut snowman sprout pizza popsicle cactus sloth bunny mouse helper owl ghost'.split(
      ' ',
    ),
  ],
  [
    'rare',
    'bear house tree globe mitten crab flamingo shark elf robot pickle wheel bee king penguin'.split(
      ' ',
    ),
  ],
  ['epic', 'drum sled deer train mail snail crown wizard phoenix star'.split(' ')],
  ['legendary', 'santa crystal moon rex disco'.split(' ')],
]

/** Where each sticker lists: the rarest first, then Wplace's album order. */
const PLACES = new Map(
  [...STICKERS]
    .reverse()
    .flatMap(([rarity, stickers]) => stickers.map((sticker) => ({ rarity, sticker })))
    .map(({ rarity, sticker }, place) => [sticker, { rarity, place }] as const),
)

export const stickerRarity = (sticker: string): StickerRarity | undefined =>
  PLACES.get(sticker)?.rarity

/** Compares two stickers, the rarest first. One Caelestis doesn't know goes last. */
export const byRarity = (left: string, right: string): number =>
  (PLACES.get(left)?.place ?? PLACES.size) - (PLACES.get(right)?.place ?? PLACES.size)

const isAlbum = (value: unknown): value is Album =>
  isRecord(value) &&
  typeof value.userId === 'number' &&
  isRecord(value.stock) &&
  Array.isArray(value.placed)

let album: Album | null | undefined
const listeners = new Set<() => void>()

/** The painter's album; null when they haven't joined the event, undefined until Wplace asks. */
export const painterAlbum = (): Album | null | undefined => album

/** Run `listener` whenever Wplace reads the painter's album. */
export const onAlbumChange = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether `album` misses `sticker`, by the rule Wplace stars challenges with. */
export const isMissing = ({ placed, stock }: Album, sticker: string): boolean =>
  !placed.includes(sticker) && !stock[sticker]

/**
 * Wplace answers every action in the event, not only its `/me` read, with the album as it then is.
 * It sends them one at a time, so the last answer is the newest.
 */
const albumRoute: RequestRoute = (request) => {
  const { origin, pathname } = request.url
  if (origin !== BACKEND_ORIGIN || !pathname.startsWith('/album/')) return
  if (/^\/album\/(map|villages)\//.test(pathname)) return
  return {
    response: (response) => {
      void response
        .clone()
        .json()
        .then((body: unknown) => {
          const me = isRecord(body) ? body.me : undefined
          if (isAlbum(me)) album = me
          // Not joined, or signed out. A busy server says nothing about either.
          else if (pathname === '/album/me' && response.status < 429) album = null
          else return
          notifyListeners(listeners, 'album listener failed')
        })
        .catch(() => count('event:album unreadable'))
      return response
    },
  }
}

/** Follow Wplace's own reads of the painter's album. Install once, with the page hooks. */
export const observeAlbum = (): void => {
  observePageRequests(albumRoute)
}
