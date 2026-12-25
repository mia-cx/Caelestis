import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const getCanvasTile = vi.hoisted(() => vi.fn())
vi.mock('#lib/api/client.js', () => ({ getCanvasTile }))
// A decoded image, here only known by its address.
vi.mock('#lib/image.js', () => ({ loadImage: async (url: string) => ({ url }) }))

import { ShownTiles } from './canvas-tiles'

beforeEach(() => {
  vi.useFakeTimers()
  getCanvasTile.mockReset()
})
afterEach(() => vi.useRealTimers())

const settle = () => vi.advanceTimersByTimeAsync(0)
const answer = (url: string, final = true) => getCanvasTile.mockResolvedValueOnce({ url, final })
/** What a drawing shows for a tile now. Each test uses tiles of its own, since drawings share them. */
const drawing = () => {
  const redraw = vi.fn()
  const tiles = new ShownTiles(redraw)
  return {
    redraw,
    leave: () => tiles.leave(),
    show: (key: `${number}/${number}`, hash: string) =>
      (tiles.get(0, key, hash) as { url: string } | null)?.url ?? null,
  }
}

it('asks once more after five seconds for a picture that may be older, then no more', async () => {
  const card = drawing()
  answer('older', false)
  answer('newer', false)
  expect(card.show('1/1', 'a')).toBeNull()
  await settle()
  expect(card.show('1/1', 'a')).toBe('older')
  await vi.advanceTimersByTimeAsync(4_999)
  expect(getCanvasTile).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(card.show('1/1', 'a')).toBe('newer')
  await vi.advanceTimersByTimeAsync(600_000)
  card.show('1/1', 'a')
  expect(getCanvasTile).toHaveBeenCalledTimes(2)
})

it('keeps the last picture while a newer hash loads, and when that fails', async () => {
  const card = drawing()
  answer('first')
  card.show('2/1', 'a')
  await settle()
  getCanvasTile.mockRejectedValue(new Error('Wplace could not be reached.'))
  expect(card.show('2/1', 'b')).toBe('first')
  await vi.advanceTimersByTimeAsync(600_000)
  expect(card.show('2/1', 'b')).toBe('first')
  // The first load, the failed one and its one retry.
  expect(getCanvasTile).toHaveBeenCalledTimes(3)

  answer('third')
  card.show('2/1', 'c')
  await settle()
  expect(card.show('2/1', 'c')).toBe('third')
})

it('loads a tile once for every card that shows it', async () => {
  const [one, two] = [drawing(), drawing()]
  answer('shared')
  one.show('3/1', 'a')
  two.show('3/1', 'a')
  await settle()
  expect(one.redraw).toHaveBeenCalled()
  expect(two.redraw).toHaveBeenCalled()
  const later = drawing()
  expect([one, two, later].map((card) => card.show('3/1', 'a'))).toEqual(Array(3).fill('shared'))
  expect(getCanvasTile).toHaveBeenCalledTimes(1)
})

it('shares every tile on screen, however many, and lets go of those that left', async () => {
  getCanvasTile.mockImplementation(async (_season, { x }) => ({ url: `tile ${x}`, final: true }))
  const keys = Array.from({ length: 50 }, (_, x) => `${x}/5` as const)
  const show = (card: ReturnType<typeof drawing>) => keys.map((key) => card.show(key, 'a'))
  const [one, two] = [drawing(), drawing()]
  show(one)
  await settle()
  expect(show(two)).toEqual(keys.map((_, x) => `tile ${x}`))
  expect(getCanvasTile).toHaveBeenCalledTimes(50)

  // Leaving lets go of the oldest beyond 32, with nothing else on screen to prompt it.
  one.leave()
  two.leave()
  drawing().show('49/5', 'a')
  drawing().show('0/5', 'a')
  await settle()
  expect(getCanvasTile.mock.calls.slice(50).map(([, { x }]) => x)).toEqual([0])

  // A card that comes back shares what it kept.
  expect(one.show('1/5', 'a')).toBe('tile 1')
  expect(drawing().show('1/5', 'a')).toBe('tile 1')
  expect(getCanvasTile).toHaveBeenCalledTimes(51)
})

it('loads six at a time, and skips cards that scrolled away while they waited', async () => {
  const answers: (() => void)[] = []
  getCanvasTile.mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push(() => resolve({ url: 'tile', final: true }))
      }),
  )
  const cards = Array.from({ length: 20 }, (_, index) => {
    const card = drawing()
    card.show(`${index}/4`, 'a')
    return card
  })
  await settle()
  expect(getCanvasTile).toHaveBeenCalledTimes(6)

  for (const card of cards.slice(0, 18)) card.leave()
  answers[0]?.()
  await settle()
  const asked = getCanvasTile.mock.calls.map(([, tile]) => tile.x)
  expect(asked).toEqual([0, 1, 2, 3, 4, 5, 18])

  // One that scrolls back is asked for after all.
  cards[9]?.show('9/4', 'a')
  for (const free of answers) free()
  await settle()
  expect(getCanvasTile.mock.calls.map(([, tile]) => tile.x)).toEqual([...asked, 19, 9])
  for (const free of answers) free()
  await settle()
})
