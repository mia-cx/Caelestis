import type { ChallengesModel } from '@caelestis/ui/elements'
import { afterEach, expect, it, vi } from 'vitest'

const navigateTo = vi.hoisted(() => vi.fn())
vi.mock('../templates/navigate.js', () => ({ navigateTo }))
vi.mock('./theme.js', () => ({ applyWplaceTheme: vi.fn() }))

const ME = 1

let answers: Record<string, () => Response | Promise<Response>> = {}
const sent: string[] = []
let restore: (() => void) | undefined

/** Wplace sends one of its own requests, and Caelestis has read the answer. */
const wplaceReads = async (path: string, body: unknown, status = 200): Promise<void> => {
  answers = { [path]: () => Response.json(body, { status }) }
  await window.fetch(`https://backend.wplace.live/album${path}`)
  await new Promise((resolve) => setTimeout(resolve))
}

const village = (userId: number, x: number, y: number, offers: [number, string, number][]) => ({
  userId,
  name: `Painter ${userId}`,
  x,
  y,
  offers: offers.map(([id, sticker, at]) => ({ id, sticker, at })),
})
const me = (placed: string[], stock: Record<string, number> = {}) => ({
  me: { userId: ME, placed, stock },
})

const menu = () =>
  document.querySelector('caelestis-challenges') as HTMLElement & { model: ChallengesModel }
/** What the window lists, as "sticker by painter" under each heading. */
const listed = () => {
  const names = (rows: ChallengesModel['missing']) =>
    rows.map((row) => `${row.sticker} by ${row.village}`)
  return { missing: names(menu().model.missing), others: names(menu().model.others) }
}

let stop: (() => void) | undefined
/** Open the window on a page Wplace has read nothing for yet. */
const open = async (): Promise<void> => {
  vi.resetModules()
  const { observeAlbum } = await import('../event-album.js')
  const { observeVillages } = await import('../event-villages.js')
  const { installPageRequestObserver } = await import('../page-requests.js')
  const { startChallenges, toggleChallenges } = await import('./event-challenges.js')
  observeVillages()
  observeAlbum()
  Object.assign(window, {
    fetch: async (url: string) => {
      const path = url.replace('https://backend.wplace.live/album', '')
      sent.push(path)
      return answers[path]?.() ?? Response.error()
    },
  })
  const hook = installPageRequestObserver(window, false)
  restore = () => hook?.restore()
  stop = startChallenges()
  toggleChallenges(document.body.appendChild(document.createElement('button')))
}
afterEach(() => {
  stop?.()
  restore?.()
  sent.length = 0
  document.body.replaceChildren()
})

it('lists what the album misses first, by rarity, and follows villages and album as they change', async () => {
  await open()
  expect(menu().model.joined).toBe(true)
  expect(listed()).toEqual({ missing: [], others: [] })

  await wplaceReads('/me', me(['santa', 'ball'], { drum: 1, king: 0 }))
  await wplaceReads('/map/0/0', [
    village(2, 3, 4, [
      [1, 'ball', 10],
      [2, 'king', 10],
      [3, 'moon', 10],
    ]),
    village(3, 5, 4, [
      [1, 'moon', 20],
      [2, 'santa', 10],
      [3, 'drum', 10],
    ]),
    // The painter's own village.
    village(ME, 6, 6, [[1, 'moon', 30]]),
  ])
  expect(listed()).toEqual({
    // The newest of the same sticker first. A stock of 0 is missing, one in hand is not.
    missing: ['moon by Painter 3', 'moon by Painter 2', 'king by Painter 2'],
    others: ['santa by Painter 3', 'drum by Painter 3', 'ball by Painter 2'],
  })

  // The painter wins a moon; another chunk loads, and the first comes back without its king.
  await wplaceReads('/challenges/accept', { result: {}, ...me(['santa', 'ball'], { moon: 1 }) })
  await wplaceReads('/map/-1/0', [village(4, -2, 4, [[1, 'star', 10]])])
  await wplaceReads('/map/0/0', [village(2, 3, 4, [[3, 'moon', 10]])])
  expect(listed()).toEqual({
    missing: ['star by Painter 4'],
    others: ['moon by Painter 2'],
  })
  // Everything came from Wplace's own requests.
  expect(sent).toEqual(['/me', '/map/0/0', '/challenges/accept', '/map/-1/0', '/map/0/0'])
})

it("shows Wplace's names once they load, after the list is open", async () => {
  await open()
  await wplaceReads('/me', me([]))
  await wplaceReads('/map/0/0', [village(2, 3, 4, [[1, 'moon', 10]])])
  const { useWplaceCatalog } = await import('../wplace-messages.js')
  useWplaceCatalog(() => ({
    christmas_album_sticker_moon: 'Maanlander',
    christmas_album_rules_tier_legendary: 'Legendarisch',
  }))
  expect(menu().model.missing).toMatchObject([
    { sticker: 'Maanlander', rarity: { label: 'Legendarisch' } },
  ])
})

it("moves the map to the chosen challenge's village", async () => {
  await open()
  await wplaceReads('/me', me([]))
  await wplaceReads('/map/-1/0', [village(4, -2, 4, [[1, 'star', 10]])])
  const key = menu().model.missing[0]?.key ?? ''
  const goFrom = (covers: DOMRect): void => {
    menu().dispatchEvent(
      new CustomEvent('caelestis-challenges-intent', { detail: { type: 'go', key, covers } }),
    )
  }
  // The list along the right edge leaves the map's left side free.
  goFrom(new DOMRect(window.innerWidth - 336, 380, 320, 500))
  // Village -2, 4: 72 pixels to a village, from the corner of village 0, 0 at 466000, 35000.
  expect(navigateTo).toHaveBeenLastCalledWith(expect.objectContaining({ x: 465_892, y: 35_324 }), {
    area: { left: 0, top: 0, width: window.innerWidth - 336, height: window.innerHeight },
  })
  // With its button moved to the top left, it leaves the right side.
  goFrom(new DOMRect(56, 8, 320, 500))
  expect(navigateTo).toHaveBeenLastCalledWith(expect.anything(), {
    area: { left: 376, top: 0, width: window.innerWidth - 376, height: window.innerHeight },
  })
  // Ready for the next one.
  expect(menu().model.open).toBe(true)
})

it('knows a painter who has not joined from one whose album a busy server withheld', async () => {
  await open()
  await wplaceReads('/me', { error: 'busy' }, 503)
  expect(menu().model.joined).toBe(true)
  await wplaceReads('/me', { now: 1, me: null, free: 12 })
  expect(menu().model.joined).toBe(false)
  expect(listed()).toEqual({ missing: [], others: [] })
})

const press = (type: 'refresh'): void => {
  menu().dispatchEvent(new CustomEvent('caelestis-challenges-intent', { detail: { type } }))
}
/** Six chunks with one challenge each, and a painter who misses them all. */
const readSixChunks = async (): Promise<string[]> => {
  await wplaceReads('/me', me([]))
  const paths = [0, 1, 2, 3, 4, 5].map((chunk) => `/map/${chunk}/0`)
  for (const [chunk, path] of paths.entries())
    await wplaceReads(path, [village(10 + chunk, chunk * 32, 0, [[1, 'moon', 10 - chunk]])])
  sent.length = 0
  return paths
}

it('reads every loaded chunk again on refresh, a few at a time, and keeps what it could not read', async () => {
  await open()
  expect(menu().model.refresh).toBe('unavailable')
  const paths = await readSixChunks()
  expect([menu().model.refresh, sent.length]).toEqual(['ready', 0])

  const answer: Record<string, (response: Response) => void> = {}
  answers = Object.fromEntries(
    paths.map((path) => [path, () => new Promise((resolve) => (answer[path] = resolve))]),
  )
  press('refresh')
  press('refresh')
  expect(menu().model.refresh).toBe('busy')
  expect(sent).toEqual(paths.slice(0, 4))

  // Someone took the first, the second fails, and the others gained nothing.
  answer['/map/0/0']?.(Response.json([village(10, 0, 0, [])]))
  answer['/map/1/0']?.(Response.json({ error: 'broken' }, { status: 500 }))
  await vi.waitFor(() => expect(sent).toEqual(paths))
  for (const chunk of [2, 3, 4, 5])
    answer[`/map/${chunk}/0`]?.(
      Response.json([village(10 + chunk, chunk * 32, 0, [[1, 'moon', 10 - chunk]])]),
    )
  await vi.waitFor(() => expect(menu().model.refresh).toBe('ready'))
  expect(listed().missing).toEqual([11, 12, 13, 14, 15].map((id) => `moon by Painter ${id}`))
})

it.each([
  ['with 429', () => Response.json({}, { status: 429 })],
  // What the page sees of a refusal without CORS headers, or offline.
  ['without a readable answer', () => Promise.reject(new TypeError('Failed to fetch'))],
])('stops when Wplace refuses %s, says so, and keeps the list', async (_, refuse) => {
  await open()
  const paths = await readSixChunks()
  answers = Object.fromEntries(paths.map((path) => [path, refuse]))
  press('refresh')
  await vi.waitFor(() => expect(menu().model.refresh).toBe('failed'))
  expect(sent).toEqual(paths.slice(0, 4))
  expect(listed().missing).toHaveLength(6)
})

it('leaves the first Escape to the race dialog over it and closes on the next', async () => {
  await open()
  const host = document.body.appendChild(document.createElement('div'))
  host.id = 'christmas-album'
  host.attachShadow({ mode: 'open' }).innerHTML = '<dialog open></dialog>'
  const pressEscape = () =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  pressEscape()
  expect(menu().model.open).toBe(true)

  host.shadowRoot?.querySelector('dialog')?.removeAttribute('open')
  pressEscape()
  expect(menu().model.open).toBe(false)
})
