import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it } from 'vitest'
import type { ProgressDatesIntent, ProgressDatesModel } from './model.js'
import ProgressDates from './ProgressDates.svelte'

let component: ReturnType<typeof mount> | null = null
afterEach(() => {
  if (component !== null) unmount(component)
  component = null
  document.body.replaceChildren()
})

const day = (label: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>('.calendar-day:not([data-outside-month])'),
  ].find((element) => element.textContent?.trim() === label)
  if (found === undefined) throw new Error(`No day ${label}`)
  return found
}

it('saves a newly picked start with an open end, while the dialog shows it is saving', () => {
  const intents: ProgressDatesIntent[] = []
  const props = $state<{
    model: ProgressDatesModel
    onIntent: (intent: ProgressDatesIntent) => void
  }>({
    model: {
      open: true,
      name: 'Folder',
      folder: true,
      dates: { start: '2026-10-22', end: '2026-10-29' },
      busy: false,
      error: null,
    },
    onIntent: (intent) => intents.push(intent),
  })
  component = mount(ProgressDates, { target: document.body, props })
  flushSync()

  day('10').click()
  flushSync()
  document.querySelector<HTMLButtonElement>('button[type=submit]')?.click()
  flushSync()
  expect(intents.at(-1)).toEqual({ type: 'save', dates: { start: '2026-10-10', end: '' } })

  // The host marks the dialog busy as the save starts; that must not throw or move the dates.
  expect(() => {
    props.model = { ...props.model, busy: true }
    flushSync()
  }).not.toThrow()
  const [shownStart, shownEnd] = [...document.querySelectorAll('dd')].map((dd) =>
    dd.textContent?.trim(),
  )
  expect(shownStart).toBe(
    new Date(Date.UTC(2026, 9, 10)).toLocaleDateString(navigator.language, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  )
  expect(shownEnd).toBe('None')
})
