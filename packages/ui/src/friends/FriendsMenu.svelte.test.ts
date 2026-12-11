import { flushSync, mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import FriendsMenu from './FriendsMenu.svelte'
import type { FriendsMenuIntent, FriendsMenuModel } from './model.js'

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

const ada = {
  id: 7,
  name: 'Ada',
  allianceName: '',
  note: 'paints the moon',
  tags: ['crew'],
  located: false,
  synced: true,
}

const open = (model: Omit<FriendsMenuModel, 'open' | 'anchor' | 'limits'>) => {
  const intents: FriendsMenuIntent[] = []
  const anchor = document.body.appendChild(document.createElement('button'))
  const props = $state<{ model: FriendsMenuModel; onIntent: (intent: FriendsMenuIntent) => void }>({
    model: { open: true, anchor, limits: { name: 100, note: 500, tag: 32 }, ...model },
    onIntent: (intent) => intents.push(intent),
  })
  component = mount(FriendsMenu, { target: document.body, props })
  flushSync()
  return { props, intents }
}

const field = <T extends HTMLInputElement | HTMLTextAreaElement>(label: string): T => {
  const found = [...document.querySelectorAll('label')].find((each) =>
    each.textContent?.startsWith(label),
  )
  const control = found?.querySelector<T>('input, textarea')
  if (control == null) throw new Error(`No ${label} field`)
  return control
}

const type = (control: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  control.value = text
  control.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}

const submit = (): void => {
  document.querySelector('form')?.requestSubmit()
  flushSync()
}

it('keeps a draft while the model refreshes, and starts over only for a new form', () => {
  const player = { id: 9, name: 'Bo', note: '', tags: '' }
  const { props } = open({ friends: [], form: { key: 1, player } })
  type(field('Note'), 'griefed the moon')

  // The leaderboard arriving rebuilds the model, with the same form request.
  props.model = { ...props.model, friends: [ada], form: { key: 1, player: { ...player } } }
  flushSync()
  expect(field('Note').value).toBe('griefed the moon')

  props.model = { ...props.model, form: { key: 2, player } }
  flushSync()
  expect(field('Note').value).toBe('')
})

it("opens an existing friend's saved note and tags when their ID is added again", async () => {
  const { intents } = open({ friends: [ada] })
  document.querySelector<HTMLButtonElement>('button[aria-label="Add friend"]')?.click()
  flushSync()
  type(field('Wplace ID'), '#7')

  submit()
  expect(intents).toEqual([])
  expect(document.querySelector('h2')?.textContent).toBe('Edit friend')
  expect(field('Note').value).toBe('paints the moon')
  expect(field('Tags').value).toBe('crew')

  type(field('Note'), 'griefed the moon')
  await tick()
  submit()
  expect(intents).toEqual([{ type: 'save', id: 7, note: 'griefed the moon' }])
})

it('saves only the fields the painter changed, so tags synced while the form was open stay', async () => {
  const { props, intents } = open({
    friends: [ada],
    form: { key: 1, player: { ...ada, tags: 'crew' } },
  })

  // Another device's tag edit arrives while the form is open.
  props.model = { ...props.model, friends: [{ ...ada, tags: ['sky'] }] }
  flushSync()
  type(field('Note'), 'griefed the moon')
  await tick()
  submit()

  expect(intents).toEqual([{ type: 'save', id: 7, note: 'griefed the moon' }])
})

it('adds a new ID as typed, and drops a saved friend’s details once their ID is corrected', async () => {
  const { intents } = open({ friends: [ada] })
  document.querySelector<HTMLButtonElement>('button[aria-label="Add friend"]')?.click()
  flushSync()
  const id = field('Wplace ID')
  type(id, '7')
  id.dispatchEvent(new Event('change', { bubbles: true }))
  flushSync()
  expect(field('Note').value).toBe('paints the moon')

  type(id, '8')
  id.dispatchEvent(new Event('change', { bubbles: true }))
  flushSync()
  expect(document.querySelector('h2')?.textContent).toBe('Add friend')
  expect([field('Name').value, field('Note').value, field('Tags').value]).toEqual(['', '', ''])

  type(field('Name'), 'Bo')
  type(field('Note'), 'new here')
  await tick()
  submit()
  expect(intents).toEqual([{ type: 'save', id: 8, name: 'Bo', note: 'new here', tags: '' }])
})
