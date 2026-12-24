import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { installTakenChallenges } from './event-taken.js'
import { observeVillages } from './event-villages.js'
import { installPageRequestObserver } from './page-requests.js'

const MAP = 'https://backend.wplace.live/album/map/0/-1'

/** Every village read sent, answered when the test says so. */
let reads: { answer: (offers: readonly number[]) => void; fail: () => void }[] = []
let restore: (() => void) | undefined

const villages = (offers: readonly number[]) => [
  {
    userId: 7,
    name: 'Ada',
    x: 5,
    y: -3,
    offers: offers.map((id) => ({ id, sticker: 'moon', at: 1_000 + id })),
  },
]

/** Wplace's village map and race dialog, drawn the way its event draws them. */
const event = () => {
  const root = (html: string): ShadowRoot => {
    const host = document.createElement('div')
    document.body.append(host)
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = `<div class="event-ui">${html}</div>`
    return shadow
  }
  const map = root(
    '<div id="map"><div id="land"><div class="cell" data-x="5" data-y="-3"><button class="marker"></button></div></div></div>',
  )
  const ui = root(
    '<dialog id="dialog"><h2 id="heading"></h2><section id="content"></section></dialog>',
  )
  const content = ui.querySelector('#content') as HTMLElement
  const heading = ui.querySelector('#heading') as HTMLElement
  let bet = 0
  let raced = 0
  const drawRace = (): void => {
    content.innerHTML = `
      ${'<button data-action="unstage:0"></button>'.repeat(bet)}
      <button data-action="stake:nut"></button>
      <div class="terms" role="status">Rules</div>
      <button data-action="challenge" ${bet === 0 ? 'disabled' : ''}></button>`
  }
  map.querySelector('button')?.addEventListener('click', (click) => {
    click.stopPropagation()
    bet = 0
    heading.innerHTML = 'Ada'
    content.innerHTML =
      '<button data-action="offer:26"></button><button data-action="offer:27"></button>'
  })
  content.addEventListener('click', (click) => {
    const action = (click.target as HTMLElement).dataset.action
    if (action === 'stake:nut') bet += 1
    if (action?.startsWith('unstage')) bet -= 1
    if (action === 'challenge') raced += 1
    else drawRace()
  })
  const button = (action: string) =>
    content.querySelector(`[data-action="${action}"]`) as HTMLButtonElement
  return {
    openVillage: () => map.querySelector('button')?.click(),
    press: (action: string) => button(action).click(),
    status: () => content.querySelector('.terms')?.textContent,
    canRace: () => !button('challenge').disabled,
    raced: () => raced,
  }
}

beforeAll(() => {
  observeVillages()
  installTakenChallenges()
})

beforeEach(async () => {
  reads = []
  const fetch = (): Promise<Response> =>
    new Promise((resolve, reject) => {
      reads.push({
        answer: (offers) => resolve(Response.json(villages(offers))),
        fail: () => reject(new TypeError('offline')),
      })
    })
  Object.assign(window, { fetch })
  const hook = installPageRequestObserver(window, false)
  restore = () => hook?.restore()
  // Wplace's own read, before the painter opens anything.
  const read = window.fetch(MAP, { cache: 'no-cache' })
  reads.shift()?.answer([26, 27])
  await read
  await settled()
})

afterEach(async () => {
  for (const { fail } of reads) fail()
  await settled()
  restore?.()
  document.body.replaceChildren()
})

/** Lets every answer already given reach the dialog. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve))

const TAKEN = 'Someone else already got this challenge.'

it('stops a race for a challenge someone took since the village was opened', async () => {
  const wplace = event()
  wplace.openVillage()
  wplace.press('offer:26')
  reads.shift()?.answer([27])
  await vi.waitFor(() => expect(wplace.status()).toBe(TAKEN))

  // Wplace redraws the page with its race button on.
  wplace.press('stake:nut')
  await vi.waitFor(() => expect(wplace.canRace()).toBe(false))
  expect(wplace.status()).toBe(TAKEN)

  // The village's other challenge is still there.
  wplace.openVillage()
  wplace.press('offer:27')
  reads.shift()?.answer([27])
  await settled()
  wplace.press('stake:nut')
  await settled()
  expect(wplace.canRace()).toBe(true)
  expect(wplace.status()).toBe('Rules')
})

it('checks once for each sticker added, and not for one taken back', async () => {
  const wplace = event()
  wplace.openVillage()
  wplace.press('offer:26')
  await settled()
  reads.shift()?.answer([26, 27])
  await settled()
  wplace.press('stake:nut')
  await settled()
  expect(reads).toHaveLength(1)

  // A second sticker joins the check still running.
  wplace.press('stake:nut')
  await settled()
  expect(reads).toHaveLength(1)
  reads.shift()?.answer([26, 27])
  await settled()

  wplace.press('unstage:0')
  await settled()
  expect(reads).toHaveLength(0)
  wplace.press('stake:nut')
  await settled()
  reads.shift()?.answer([27])
  await vi.waitFor(() => expect(wplace.status()).toBe(TAKEN))
})

it('lets the painter race while a check is running and after it fails', async () => {
  const wplace = event()
  wplace.openVillage()
  wplace.press('offer:26')
  wplace.press('stake:nut')
  await settled()
  expect(wplace.canRace()).toBe(true)
  reads.shift()?.fail()
  await settled()
  expect(wplace.canRace()).toBe(true)
  expect(wplace.status()).toBe('Rules')
})

it("doesn't call the painter's own race taken", async () => {
  const wplace = event()
  wplace.openVillage()
  wplace.press('offer:26')
  wplace.press('stake:nut')
  await settled()
  wplace.press('challenge')
  expect(wplace.raced()).toBe(1)
  // The race is theirs, so the village no longer offers it.
  reads.shift()?.answer([27])
  await settled()
  expect(wplace.status()).toBe('Rules')
})
