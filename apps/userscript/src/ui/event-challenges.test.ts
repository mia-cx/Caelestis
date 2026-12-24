import type { ChallengesModel } from '@caelestis/ui/elements'
import { afterEach, expect, it, vi } from 'vitest'

const navigateTo = vi.hoisted(() => vi.fn())
vi.mock('../templates/navigate.js', () => ({ navigateTo }))
vi.mock('./theme.js', () => ({ applyWplaceTheme: vi.fn() }))

const ME = 1

let answers: Record<string, () => Response> = {}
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

it("moves the map to the chosen challenge's village", async () => {
  await open()
  await wplaceReads('/me', me([]))
  await wplaceReads('/map/-1/0', [village(4, -2, 4, [[1, 'star', 10]])])
  const key = menu().model.missing[0]?.key ?? ''
  menu().dispatchEvent(
    new CustomEvent('caelestis-challenges-intent', { detail: { type: 'go', key } }),
  )
  // Village -2, 4: 72 pixels to a village, from the corner of village 0, 0 at 466000, 35000.
  expect(navigateTo).toHaveBeenCalledWith(expect.objectContaining({ x: 465_892, y: 35_324 }))
  expect(menu().model.open).toBe(false)
})

it('knows a painter who has not joined from one whose album a busy server withheld', async () => {
  await open()
  await wplaceReads('/me', { error: 'busy' }, 503)
  expect(menu().model.joined).toBe(true)
  await wplaceReads('/me', { now: 1, me: null, free: 12 })
  expect(menu().model.joined).toBe(false)
  expect(listed()).toEqual({ missing: [], others: [] })
})
