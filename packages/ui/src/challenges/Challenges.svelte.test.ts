import { flushSync, mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import Challenges from './Challenges.svelte'
import type { ChallengeModel, ChallengesIntent, ChallengesModel } from './model.js'

// Happy DOM has no top layer; real popover placement is a browser contract.
const showPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value() {} })
})
afterAll(() => {
  if (showPopover !== undefined)
    Object.defineProperty(HTMLElement.prototype, 'showPopover', showPopover)
  else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
})

let component: ReturnType<typeof mount> | null = null
afterEach(() => {
  if (component !== null) unmount(component)
  component = null
  document.body.replaceChildren()
})

const challenge = (sticker: string): ChallengeModel => ({
  key: sticker,
  sticker,
  rarity: { id: 'rare', label: 'Rare' },
  village: 'Ada',
})

const open = (others: readonly ChallengeModel[]) => {
  const intents: ChallengesIntent[] = []
  const anchor = document.body.appendChild(document.createElement('button'))
  const props: { model: ChallengesModel; onIntent: (intent: ChallengesIntent) => void } = $state({
    model: { open: true, anchor, joined: true, refresh: 'ready', missing: [], others },
    onIntent: (intent) => intents.push(intent),
  })
  component = mount(Challenges, { target: document.body, props })
  flushSync()
  const redraw = async (changes: Partial<ChallengesModel>): Promise<void> => {
    props.model = { ...props.model, ...changes }
    flushSync()
    await tick()
  }
  return { anchor, intents, redraw }
}

const focused = (): string | undefined =>
  document.activeElement?.getAttribute('aria-label') ??
  document.activeElement?.querySelector('.sticker')?.textContent ??
  undefined
const row = (sticker: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.challenge')].find(
    (each) => each.querySelector('.sticker')?.textContent === sticker,
  )
  if (found === undefined) throw new Error(`No row for ${sticker}`)
  return found
}

it('refreshes once at a time, with focus staying on the button', async () => {
  const { intents, redraw } = open([challenge('Moon')])
  const button = document.querySelector<HTMLButtonElement>('header button')
  button?.focus()
  button?.click()
  await redraw({ refresh: 'busy' })
  button?.click()
  expect(intents).toEqual([{ type: 'refresh' }])
  expect(focused()).toBe('Refreshing challenges')

  await redraw({ refresh: 'failed' })
  expect(focused()).toBe('Refresh challenges')
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not refresh')
  expect(row('Moon')).toBeDefined()
})

it('keeps keyboard focus in the list when a refresh takes the focused challenge out', async () => {
  const [moon, king, star] = [challenge('Moon'), challenge('King'), challenge('Star')]
  const { redraw } = open([moon, king, star])
  row('King').focus()
  await redraw({ others: [challenge('Owl'), star, king, moon] })
  expect(focused()).toBe('King')
  await redraw({ others: [star, moon] })
  expect(focused()).toBe('Moon')
  await redraw({ others: [star] })
  expect(focused()).toBe('Star')
  await redraw({ others: [] })
  expect(document.activeElement?.getAttribute('role')).toBe('dialog')
})

it('stays open when its button goes back into a closed overflow menu', async () => {
  const { anchor, intents } = open([challenge('Moon')])
  anchor.remove()
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  expect(intents).toEqual([])
})

it('closes from its own button, with focus back on what opened it', () => {
  const { anchor, intents } = open([challenge('Moon')])
  document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click()
  expect(intents).toEqual([{ type: 'close' }])
  expect(document.activeElement).toBe(anchor)
})
