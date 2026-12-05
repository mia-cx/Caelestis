import { flushSync, mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import CaptureRun from '../src/capture/CaptureRun.svelte'
import type { CaptureRunMember, CaptureRunModel } from '../src/capture/model.js'

const row = (
  id: string,
  name: string,
  extra: Partial<CaptureRunMember> = {},
): CaptureRunMember => ({
  id,
  name,
  colour: 'red',
  drafted: 0,
  length: 40,
  me: false,
  guard: false,
  reserve: false,
  closes: false,
  hosts: false,
  vacant: false,
  waiting: false,
  ready: null,
  latencyMs: null,
  painted: null,
  ...extra,
})
const ada = row('a', 'Ada')
const bea = row('b', 'Bea', { me: true, hosts: true, closes: true })
const wren = row('w', 'Wren', { length: 0, waiting: true })
const cy = row('c', 'Cy', { length: 0, waiting: true })

/** A locked lobby this painter hosts, with Wren and Cy waiting for the next lock-in. */
const lobby = (members: readonly CaptureRunMember[]): CaptureRunModel => ({
  phase: 'gathering',
  collapsed: false,
  canRun: true,
  canTakeHost: false,
  canShowLine: true,
  servers: [],
  named: false,
  server: null,
  painters: 2,
  maxPainters: 8,
  guards: 0,
  maxGuards: 1,
  staggerMs: 500,
  leadMs: 10_000,
  distribution: 'even',
  waitForReady: false,
  anchorInset: 3,
  planMode: 'balanced',
  anchor: null,
  members,
  watchers: [],
  role: 'painter',
  proposals: [],
  locked: true,
  needs: 0,
  canStart: false,
  mySlotAt: null,
  myTurn: 1,
  turns: 1,
  startsAt: null,
  gained: null,
  result: null,
  canStop: false,
  code: null,
})

// Happy DOM has no popover: this one opens and closes as a browser's does, telling the menu first.
const OPEN = 'data-popover-open'
const toggle = (element: HTMLElement, newState: 'open' | 'closed') => {
  element.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState }))
  element.toggleAttribute(OPEN, newState === 'open')
}
beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    showPopover: {
      configurable: true,
      value: function (this: HTMLElement) {
        toggle(this, 'open')
      },
    },
    hidePopover: {
      configurable: true,
      value: function (this: HTMLElement) {
        toggle(this, 'closed')
      },
    },
  })
})
afterAll(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
  Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover')
})

const mounted: object[] = []
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
})

/** The card with Ada's Switch with… picker open, and the props to change the lobby under it. */
const picking = async () => {
  const props = $state({ model: lobby([ada, bea, wren, cy]), onIntent: () => {} })
  const target = document.body.appendChild(document.createElement('div'))
  mounted.push(mount(CaptureRun, { target, props }))
  flushSync()
  const trigger = target.querySelector<HTMLButtonElement>('button[aria-label="Actions for Ada"]')
  trigger?.click()
  await tick()
  const menu = target.querySelector<HTMLElement>('[role="menu"]')
  ;[...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
    .find((item) => item.textContent === 'Switch with…')
    ?.click()
  await tick()
  await tick()
  const items = () =>
    [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].map(
      (item) => item.textContent,
    )
  expect(items()).toEqual(['Wren', 'Cy'])
  expect(document.activeElement?.textContent).toBe('Wren')
  return { props, menu, trigger, items }
}

it('closes the picker once its place is switched out by someone else', async () => {
  const { props, menu } = await picking()
  // Another administrator switched Cy into Ada's place: Ada now waits, and Wren, in focus, still does.
  props.model = lobby([
    { ...cy, waiting: false, length: 40 },
    bea,
    wren,
    { ...ada, waiting: true, length: 0 },
  ])
  flushSync()
  expect(menu?.hasAttribute(OPEN)).toBe(false)
})

it('closes the picker, back to its row, when the painter it had focus on stops waiting', async () => {
  const { props, menu, trigger } = await picking()
  props.model = lobby([ada, bea, cy])
  flushSync()
  // Never left on Cy, where Enter would switch in someone else.
  expect(document.activeElement).toBe(trigger)
  expect(menu?.hasAttribute(OPEN)).toBe(false)
})

it('keeps focus on its painter when someone listed before them stops waiting', async () => {
  const { props, menu, items } = await picking()
  ;[...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])][1]?.focus()
  expect(document.activeElement?.textContent).toBe('Cy')
  props.model = lobby([ada, bea, cy])
  flushSync()
  expect(items()).toEqual(['Cy'])
  expect(document.activeElement?.textContent).toBe('Cy')
  expect(menu?.hasAttribute(OPEN)).toBe(true)
})

it('closes a one-click switch, back to its row, once its painter is seated elsewhere', async () => {
  const intents: unknown[] = []
  const dan = row('d', 'Dan')
  const props = $state({
    model: lobby([ada, bea, dan, wren]),
    onIntent: (intent: unknown) => intents.push(intent),
  })
  const target = document.body.appendChild(document.createElement('div'))
  mounted.push(mount(CaptureRun, { target, props }))
  flushSync()
  const trigger = target.querySelector<HTMLButtonElement>('button[aria-label="Actions for Ada"]')
  trigger?.click()
  await tick()
  const menu = target.querySelector<HTMLElement>('[role="menu"]')
  expect(document.activeElement?.textContent).toBe('Switch with Wren')
  // Another administrator switched Wren into Dan's place: Dan is now the one waiting.
  props.model = lobby([
    ada,
    bea,
    { ...wren, waiting: false, length: 40 },
    { ...dan, waiting: true, length: 0 },
  ])
  flushSync()
  // Never left on Switch with Dan, where Enter would seat someone the host didn't choose.
  expect(document.activeElement).toBe(trigger)
  expect(menu?.hasAttribute(OPEN)).toBe(false)
  expect(intents).toEqual([])
})
