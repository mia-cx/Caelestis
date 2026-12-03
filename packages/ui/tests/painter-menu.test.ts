import { flushSync, mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PainterMenuIntent, PainterMenuModel } from '../src/painter-menu/model.js'
import PainterMenu from '../src/painter-menu/PainterMenu.svelte'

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

const mounted: object[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
})

const model = {
  id: 'menu-1',
  x: 40,
  y: 40,
  painters: [
    { key: 'session-ada', name: 'Ada', userId: 1, colour: 'red', banScopes: ['event', 'server'] },
    { key: 'session-bea', name: 'Bea', userId: 2, colour: 'blue', banScopes: ['server'] },
  ],
} satisfies PainterMenuModel

const render = async () => {
  const intents: PainterMenuIntent[] = []
  const target = document.body.appendChild(document.createElement('div'))
  mounted.push(
    mount(PainterMenu, { target, props: { model, onIntent: (intent) => intents.push(intent) } }),
  )
  await tick()
  await tick()
  return { target, intents }
}

/** The painter rows of the top menu. */
const painters = (target: HTMLElement) => [
  ...target.querySelectorAll<HTMLButtonElement>(
    '[data-caelestis-context-menu] > [data-submenu] > [role="menuitem"]',
  ),
]

/** The open submenu's actions, by name. */
const actions = (target: HTMLElement) => {
  const submenu = target.querySelector('[data-submenu] [role="menu"]')
  return {
    label: submenu?.getAttribute('aria-label'),
    items: [...(submenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])],
  }
}

const key = (element: Element, name: string) =>
  element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))

const hover = (element: Element) =>
  element.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))

describe('the painter menu an administrator opens on the map', () => {
  it('lists every painter under the pointer, each opening its actions', async () => {
    const { target } = await render()
    const rows = painters(target)
    expect(rows.map((row) => row.textContent?.trim())).toEqual(['Ada #1', 'Bea #2'])
    expect(rows.map((row) => row.getAttribute('aria-haspopup'))).toEqual(['menu', 'menu'])
    expect(actions(target).items).toEqual([])
  })

  it('opens a painter’s actions on ArrowRight, and Escape steps back one level at a time', async () => {
    const { target, intents } = await render()
    const [ada] = painters(target)
    ada!.focus()
    key(ada!, 'ArrowRight')
    await tick()
    await tick()
    const opened = actions(target)
    expect(opened.label).toBe('Ada #1')
    expect(opened.items.map((item) => item.textContent?.trim())).toEqual([
      'Fly to',
      'Ban from event',
      'Ban from server',
    ])
    expect(ada!.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(opened.items[0])

    key(opened.items[0]!, 'Escape')
    flushSync()
    expect(actions(target).items).toEqual([])
    expect(document.activeElement).toBe(ada)
    expect(intents).toEqual([])

    key(ada!, 'Escape')
    expect(intents).toEqual([{ type: 'dismiss' }])
  })

  it('opens on a mouse rest, holds while the pointer crosses a sibling into it, and acts for its painter', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { target, intents } = await render()
    const [ada, bea] = painters(target)
    hover(ada!)
    flushSync()
    expect(actions(target).items).toEqual([])
    vi.runAllTimers()
    flushSync()
    expect(actions(target).label).toBe('Ada #1')

    // On the diagonal from Ada's row to her submenu, the pointer brushes Bea's row first.
    hover(bea!)
    target
      .querySelector('[data-submenu] [role="menu"]')!
      .dispatchEvent(new PointerEvent('pointerenter'))
    vi.runAllTimers()
    flushSync()
    expect(actions(target).label).toBe('Ada #1')
    actions(target).items[1]!.click()
    expect(intents).toEqual([{ type: 'ban', key: 'session-ada', scope: 'event' }])

    // Resting on Bea switches to her actions.
    hover(bea!)
    vi.runAllTimers()
    flushSync()
    expect(actions(target).label).toBe('Bea #2')
    actions(target).items[0]!.click()
    expect(intents).toEqual([
      { type: 'ban', key: 'session-ada', scope: 'event' },
      { type: 'fly', key: 'session-bea' },
    ])
  })

  it('opens nothing for a row the pointer brushes on its way out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { target } = await render()
    const [ada] = painters(target)
    hover(ada!)
    ada!.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))
    vi.runAllTimers()
    flushSync()
    expect(actions(target).items).toEqual([])
  })
})
