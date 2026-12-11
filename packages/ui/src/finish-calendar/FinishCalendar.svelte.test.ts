import { flushSync, mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import FinishCalendar from './FinishCalendar.svelte'
import type { FinishCalendarIntent, FinishCalendarModel, FinishEventModel } from './model.js'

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
  vi.useRealTimers()
})

const open = (events: readonly FinishEventModel[]) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 11, 9, 0))
  const intents: FinishCalendarIntent[] = []
  const anchor = document.body.appendChild(document.createElement('button'))
  const props: { model: FinishCalendarModel; onIntent: (intent: FinishCalendarIntent) => void } =
    $state({
      model: { open: true, anchor, events, loading: false },
      onIntent: (intent) => intents.push(intent),
    })
  component = mount(FinishCalendar, { target: document.body, props })
  flushSync()
  /** Hand the calendar a fresh model, as each redraw does. */
  const redraw = (changes: Partial<FinishCalendarModel>): void => {
    props.model = { ...props.model, ...changes }
    flushSync()
  }
  return { intents, redraw }
}

const day = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button.day')].find((button) =>
    button.getAttribute('aria-label')?.includes(name),
  )
  if (found === undefined) throw new Error(`No day ${name}`)
  return found
}

const listed = (): string[] =>
  [...document.querySelectorAll('.event .name')].map((name) => name.textContent ?? '')

const moon = {
  key: 'moon',
  name: 'Moon',
  at: new Date(2026, 11, 14, 15, 40).getTime(),
  finished: false,
}
const flag = {
  key: 'flag',
  name: 'Flag',
  at: new Date(2026, 11, 14, 8, 5).getTime(),
  finished: true,
}
const comet = {
  key: 'comet',
  name: 'Comet',
  at: new Date(2027, 0, 3, 12).getTime(),
  finished: false,
}

it('puts each template on its day, lists the chosen day by time, and flies to the one picked', () => {
  const { intents } = open([moon, flag, comet])

  expect(day('December 14').getAttribute('aria-label')).toContain('2 templates finish')
  expect(day('December 11').getAttribute('aria-current')).toBe('date')
  expect(listed()).toEqual([])

  day('December 14').click()
  flushSync()
  expect(listed()).toEqual(['Flag', 'Moon'])

  const moonRow = [...document.querySelectorAll<HTMLButtonElement>('.event')].find((row) =>
    row.textContent?.includes('Moon'),
  )
  moonRow?.click()
  expect(intents).toEqual([{ type: 'go', key: 'moon' }])
})

it('moves through days and months from the keyboard', async () => {
  open([moon, comet])
  const press = async (key: string): Promise<void> => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    flushSync()
    await tick()
  }

  await tick()
  expect(document.activeElement).toBe(day('December 11'))
  await press('ArrowDown')
  await press('ArrowRight')
  await press('ArrowRight')
  await press('ArrowLeft')
  expect(document.activeElement).toBe(day('December 19'))

  await press('PageDown')
  expect(document.querySelector('h2')?.textContent).toBe('January 2027')
  expect(document.activeElement).toBe(day('January 19'))
  expect(day('January 3').getAttribute('aria-label')).toContain('1 template finishes')
})

it('keeps the chosen day and focus when a redraw brings new events', async () => {
  const { redraw } = open([moon])
  await tick()
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }),
  )
  flushSync()
  await tick()

  redraw({ events: [moon, comet], loading: false })
  await tick()

  expect(document.querySelector('h2')?.textContent).toBe('January 2027')
  expect(document.activeElement).toBe(day('January 11'))
  expect(day('January 3').getAttribute('aria-label')).toContain('1 template finishes')
})
