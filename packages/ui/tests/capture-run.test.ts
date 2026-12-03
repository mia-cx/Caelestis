import { flushSync, mount, tick, unmount } from 'svelte'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import CaptureRun from '../src/capture/CaptureRun.svelte'
import type {
  CaptureRunIntent,
  CaptureRunMember,
  CaptureRunModel,
  CaptureServer,
} from '../src/capture/model.js'

const ada = {
  id: 'a',
  name: 'Ada',
  colour: 'red',
  drafted: 40,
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
} satisfies CaptureRunMember
const bea = { ...ada, id: 'b', name: 'Bea', colour: 'blue', drafted: 12, me: true }

const counting = {
  phase: 'countdown',
  collapsed: false,
  canRun: false,
  canTakeHost: false,
  canShowLine: true,
  servers: [],
  named: false,
  server: null,
  painters: 2,
  maxPainters: 8,
  guards: 0,
  maxGuards: 2,
  staggerMs: 500,
  leadMs: 10_000,
  distribution: 'even',
  waitForReady: false,
  anchorInset: 3,
  planMode: 'balanced',
  anchor: null,
  members: [ada, bea],
  watchers: [],
  role: 'painter',
  proposals: [],
  locked: true,
  needs: 0,
  canStart: false,
  mySlotAt: null,
  myTurn: 2,
  turns: 2,
  startsAt: null,
  gained: null,
  result: null,
  canStop: false,
  code: null,
} satisfies CaptureRunModel

const gathering = { ...counting, phase: 'gathering', canRun: true } satisfies CaptureRunModel

const mounted: object[] = []
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
})

const render = (model: CaptureRunModel, intents: CaptureRunIntent[] = []) => {
  const target = document.body.appendChild(document.createElement('div'))
  mounted.push(
    mount(CaptureRun, { target, props: { model, onIntent: (intent) => intents.push(intent) } }),
  )
  flushSync()
  return target
}

/** A button by its accessible name: its label, or its text for a text button. */
const button = (card: HTMLElement, label: string) =>
  [...card.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label,
  ) ?? null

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

/** Open a row's actions from its menu button, and read the menu's choices. */
const actionsFor = async (card: HTMLElement, name: string) => {
  button(card, `Actions for ${name}`)?.click()
  await tick()
  const menu = card.querySelector(`[role="menu"][aria-label="Actions for ${name}"]`)
  return [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent)
}

/** Pick one of a row's actions from its menu. */
const choose = async (card: HTMLElement, name: string, action: string) => {
  await actionsFor(card, name)
  const items = card.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')
  ;[...items].find((item) => item.textContent === action)?.click()
}

describe('what the capture is for, and how it went', () => {
  const bar = (card: HTMLElement) => card.querySelector('h2')?.textContent ?? ''
  const finished = { ...counting, phase: 'done', gained: 1_234 } satisfies CaptureRunModel

  it('keeps the locked wall’s gains in the bar while gathering, counting down and after', () => {
    expect(bar(render({ ...gathering, gained: 1_234 }))).toContain(
      '2 painters · gains 1,234 · 1 of 2 drafted',
    )
    expect(bar(render({ ...counting, gained: 1_234 }))).toContain('2 painters · gains 1,234')
    expect(bar(render(finished))).toContain('2 painters · gains 1,234')
  })

  /** The result's lines, as the card shows them under its bar. */
  const result = (card: HTMLElement) =>
    [...card.querySelectorAll('.result p')].map((line) => line.textContent)

  it('reads the map after the countdown: the wall still open, then the centre, then captured', () => {
    expect(result(render(finished))).toEqual(['Capture finished', 'Checking the map…'])
    const open = render({
      ...finished,
      result: { missing: 3, unfilled: 900, leaks: false },
      members: [
        { ...ada, painted: 40 },
        { ...bea, length: 40, painted: 37 },
      ],
    })
    expect(result(open)).toEqual(['Wall not closed', "3 pixels of the wall aren't yours"])
    expect(open.querySelector('[aria-label="37 of 40 pixels painted"]')).not.toBeNull()
    const closed = render({ ...finished, result: { missing: 0, unfilled: 900, leaks: false } })
    expect(result(closed)).toEqual(['Wall closed', 'Centre not filled yet: 900 pixels'])
    const leaking = render({ ...finished, result: { missing: 0, unfilled: 900, leaks: true } })
    expect(result(leaking)).toEqual(['Wall not closed', 'Your border has a gap between its ends'])
    // A tab that never saw the centre before the first slot can't say whether it filled.
    const unseen = render({ ...finished, result: { missing: 0, unfilled: null, leaks: false } })
    expect(result(unseen)).toEqual(['Wall closed'])
    const captured = { missing: 0, unfilled: 0, leaks: false }
    expect(result(render({ ...finished, result: captured }))).toEqual(['Captured'])
  })
})

describe('the card collapsing to its bar', () => {
  const bar = (card: HTMLElement) =>
    card.querySelector<HTMLButtonElement>('h2 button[aria-expanded]') ?? null

  it('toggles from its header, and keeps only the summary while collapsed', () => {
    const intents: CaptureRunIntent[] = []
    const open = render({ ...gathering, locked: true }, intents)
    expect(bar(open)?.getAttribute('aria-expanded')).toBe('true')
    expect(bar(open)?.textContent).toContain('2 painters · 1 of 2 drafted')
    bar(open)?.click()
    expect(intents).toEqual([{ type: 'set-collapsed', collapsed: true }])

    const shut = render({ ...gathering, locked: true, collapsed: true }, intents)
    expect(bar(shut)?.getAttribute('aria-expanded')).toBe('false')
    const body = shut.querySelector<HTMLElement>(`#${bar(shut)?.getAttribute('aria-controls')}`)
    expect(body?.hidden).toBe(true)
    expect(body?.contains(button(shut, 'Start countdown'))).toBe(true)
    bar(shut)?.click()
    expect(intents.at(-1)).toEqual({ type: 'set-collapsed', collapsed: false })
  })

  it('still counts down to the slot while collapsed', () => {
    const card = render({ ...counting, collapsed: true, mySlotAt: performance.now() + 4_200 })
    const clock = card.querySelector('.clock')
    expect(clock?.closest('[hidden]')).toBeNull()
    expect(clock?.textContent).toContain('Paint in')
    expect(clock?.textContent).toMatch(/00:0[34]\.\d{3}/)
  })

  it('counts the open lobbies in the list, on every server', () => {
    const lobby = {
      id: 'one',
      name: 'Ada',
      members: 3,
      started: false,
      canJoin: true,
      canWatch: true,
    }
    const list = { ...counting, phase: 'list', collapsed: true, members: [], role: null } as const
    // A lobby counting down is listed to watch, but isn't open.
    const started = { ...lobby, id: 'three', started: true, canJoin: false }
    const server = {
      id: 'https://a.test',
      name: 'North',
      canOpen: true,
      canOpenPrivate: false,
      lobbies: [lobby, started],
    }
    const other = { ...server, id: 'https://b.test', lobbies: [{ ...lobby, id: 'two' }] }
    expect(bar(render({ ...list, servers: [server, other] }))?.textContent).toContain('2 open')
    expect(
      bar(render({ ...list, servers: [{ ...server, lobbies: [started] }] }))?.textContent,
    ).toContain('None open')
  })

  it("names the lobby's server in the bar while more than one is connected", () => {
    expect(bar(render({ ...gathering, named: true, server: 'North' }))?.textContent).toContain(
      'North · 2 painters',
    )
    expect(bar(render({ ...gathering, server: 'North' }))?.textContent).not.toContain('North')
  })
})

describe('capture lobby countdown', () => {
  it('announces only the marked seconds and clamps the clock at the slot', () => {
    const spoken = (inMs: number) =>
      render({ ...counting, mySlotAt: performance.now() + inMs }).querySelector('[role="status"]')
        ?.textContent
    expect(spoken(30_000)).toContain('Countdown started')
    expect(spoken(7_400)).toContain('Paint in 10 seconds')
    expect(spoken(4_200)).toContain('Paint in 5 seconds')

    const slot = render({ ...counting, mySlotAt: performance.now() - 250 })
    expect(slot.querySelector('[role="status"]')?.textContent).toContain('Paint now')
    expect(slot.querySelector('.big')?.textContent).toBe('00:00.000')
  })
})

it("gives a reserve no steps to reach a leg they don't have", () => {
  const card = render({ ...gathering, canRun: false, role: 'reserve', myTurn: null })
  expect(card.querySelector('[aria-label="What to do"]')).toBeNull()
  expect(render(gathering).querySelector('[aria-label="What to do"]')).not.toBeNull()
})

it('tells a guard whose anchor was cut to repaint, once their slot has passed', () => {
  const card = render({
    ...counting,
    guards: 1,
    anchor: 'cut',
    myTurn: null,
    mySlotAt: performance.now() - 1_000,
  })
  expect(card.textContent).toContain('Anchor cut')
  expect(card.textContent).toContain('Repaint your line.')
})

describe('the lobby list', () => {
  const north = {
    id: 'https://north.test',
    name: 'North',
    canOpen: true,
    canOpenPrivate: false,
    lobbies: [
      { id: 'one', name: 'Ada', members: 3, started: false, canJoin: true, canWatch: true },
      { id: 'two', name: 'Cy', members: 1, started: false, canJoin: false, canWatch: false },
    ],
  } satisfies CaptureServer
  const listing = {
    ...counting,
    phase: 'list',
    members: [],
    role: null,
    servers: [north],
  } satisfies CaptureRunModel
  const joinButton = (row: Element | undefined) =>
    [...(row?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.startsWith('Join'))
  const watchButton = (row: Element | undefined) =>
    [...(row?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.startsWith('Watch'))

  it('joins or watches a lobby from its row, and opens a new one for a painter who can write', () => {
    const intents: CaptureRunIntent[] = []
    const card = render(listing, intents)
    // One server needs no heading naming it.
    expect(card.querySelector('h3')).toBeNull()
    const rows = [...card.querySelectorAll('.lobbies li')]
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('3 painters'),
      expect.stringContaining('1 painter'),
    ])
    joinButton(rows[0])?.click()
    watchButton(rows[0])?.click()
    expect(intents).toEqual([
      { type: 'join', id: 'one' },
      { type: 'watch', id: 'one' },
    ])
    expect(joinButton(rows[1])?.disabled).toBe(true)
    expect(watchButton(rows[1])?.disabled).toBe(true)
    button(card, 'New lobby')?.click()
    expect(intents.at(-1)).toEqual({ type: 'open', server: 'https://north.test' })

    const unwritable = render({ ...listing, servers: [{ ...north, canOpen: false }] })
    expect(button(unwritable, 'New lobby')).toBeNull()
  })

  it('opens a private lobby, and joins one by the code typed, where the server has them', async () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...listing, servers: [{ ...north, canOpenPrivate: true }] }, intents)
    button(card, 'New private lobby')?.click()
    expect(intents.at(-1)).toEqual({ type: 'open', server: 'https://north.test', private: true })
    const field = card.querySelector<HTMLInputElement>('input[aria-label="Private lobby code"]')
    const join = card.querySelector<HTMLButtonElement>('.code-join button')
    expect(join?.disabled).toBe(true)
    if (field === null) throw new Error('Expected the code field')
    // Typed as said aloud: lower case, a space.
    field.value = 'abc def'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    expect(join?.disabled).toBe(false)
    join?.click()
    expect(intents.at(-1)).toEqual({
      type: 'join-code',
      server: 'https://north.test',
      code: 'ABCDEF',
    })
    // A server without private lobbies offers neither.
    const older = render(listing)
    expect(button(older, 'New private lobby')).toBeNull()
    expect(older.querySelector('.code-join')).toBeNull()
  })

  it("lists each server's lobbies under its name, with New lobby on each it can write to", () => {
    const intents: CaptureRunIntent[] = []
    const south = {
      id: 'https://south.test',
      name: 'South',
      canOpen: true,
      canOpenPrivate: false,
      lobbies: [
        { id: 'three', name: 'Bea', members: 2, started: false, canJoin: true, canWatch: true },
        // A lobby counting down is watched from its own server's group too.
        { id: 'four', name: 'Di', members: 4, started: true, canJoin: false, canWatch: true },
      ],
    }
    const card = render({ ...listing, named: true, servers: [north, south] }, intents)
    const groups = [...card.querySelectorAll('h3')].map((heading) => ({
      name: heading.textContent,
      lobbies: [...(heading.parentElement?.querySelectorAll('.lobbies li') ?? [])].map(
        (row) => row.querySelector('.plan-label')?.textContent,
      ),
    }))
    expect(groups).toEqual([
      { name: 'North', lobbies: ['Ada', 'Cy'] },
      { name: 'South', lobbies: ['Bea', 'Di'] },
    ])
    button(card, 'Join Bea')?.click()
    button(card, 'Watch Di')?.click()
    button(card, 'New lobby on South')?.click()
    expect(intents).toEqual([
      { type: 'join', id: 'three' },
      { type: 'watch', id: 'four' },
      { type: 'open', server: 'https://south.test' },
    ])
    expect(button(card, 'New lobby on North')).not.toBeNull()
  })

  it('names the one server with lobbies when another connected server has nothing to show', () => {
    const card = render({ ...listing, named: true })
    expect([...card.querySelectorAll('h3')].map((heading) => heading.textContent)).toEqual([
      'North',
    ])
    expect(button(card, 'New lobby on North')).not.toBeNull()
  })

  it('offers a lobby counting down to watch alone', () => {
    const started = {
      id: 'go',
      name: 'Di',
      members: 4,
      started: true,
      canJoin: false,
      canWatch: true,
    }
    const row =
      render({ ...listing, servers: [{ ...north, lobbies: [started] }] }).querySelector(
        '.lobbies li',
      ) ?? undefined
    expect(row?.textContent).toContain('4 painters · Started')
    expect(joinButton(row)).toBeUndefined()
    expect(watchButton(row)?.disabled).toBe(false)
  })
})

describe('watching', () => {
  const wren = { id: 'w', name: 'Wren', colour: 'green', me: false }
  const viewer = {
    ...counting,
    phase: 'gathering',
    members: [ada, { ...bea, me: false }],
    role: null,
  } as const

  it('steps a painter back to watch from their own row, unless they paint alone or it counts down', () => {
    const intents: CaptureRunIntent[] = []
    button(render(gathering, intents), 'Watch')?.click()
    expect(intents).toEqual([{ type: 'watch' }])
    expect(button(render({ ...gathering, members: [bea] }), 'Watch')).toBeNull()
    expect(button(render(counting), 'Watch')).toBeNull()
  })

  it('lists who watches apart from the paint order, and joins this painter from their row', () => {
    const intents: CaptureRunIntent[] = []
    const card = render(
      { ...viewer, watchers: [wren, { ...wren, id: 'me', name: 'Me', me: true }] },
      intents,
    )
    const group = card.querySelector('[aria-labelledby="capture-run-watching"]')
    expect(card.querySelector('#capture-run-watching')?.textContent).toBe('Watching (2)')
    expect(
      [...(group?.querySelectorAll('li') ?? [])].map((row) => row.textContent?.trim()),
    ).toEqual(['Wren', expect.stringContaining('Me· You')])
    // Nobody watching counts toward the lobby's painters.
    expect(card.querySelector('h2 button')?.textContent).toContain('2 painters')
    button(card, 'Join')?.click()
    expect(intents).toEqual([{ type: 'join' }])
  })

  it('lets a watcher leave mid-countdown, where a painter can’t', () => {
    const me = { ...wren, me: true }
    expect(
      button(render({ ...viewer, phase: 'countdown', watchers: [me] }), 'Leave'),
    ).not.toBeNull()
    expect(button(render({ ...viewer, phase: 'countdown', watchers: [me] }), 'Join')).toBeNull()
    expect(button(render(counting), 'Leave')).toBeNull()
  })
})

describe('Ready', () => {
  const ready = (me: CaptureRunMember['ready'], other: CaptureRunMember['ready']) =>
    ({
      ...gathering,
      canRun: false,
      members: [
        { ...ada, ready: other },
        { ...bea, ready: me },
      ],
    }) satisfies CaptureRunModel

  it('is a toggle for this painter alone, pressed once they are Ready', () => {
    const intents: CaptureRunIntent[] = []
    const card = render(ready('unready', 'ready'), intents)
    const toggle = button(card, 'Ready')
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')
    toggle?.click()
    expect(intents).toEqual([{ type: 'set-ready', ready: true }])
    // Only one Ready button: Ada's readiness is read from her row.
    expect(card.querySelectorAll('button[aria-pressed]')).toHaveLength(1)
    const rows = [...card.querySelectorAll('[aria-label="Paint order"] li')]
    expect(rows[0]?.textContent).toContain('Ready')
    expect(rows[1]?.textContent).not.toContain('Ready')

    const pressed = render(ready('ready', 'ready'), intents)
    expect(button(pressed, 'Ready')?.getAttribute('aria-pressed')).toBe('true')
    button(pressed, 'Ready')?.click()
    expect(intents.at(-1)).toEqual({ type: 'set-ready', ready: false })
  })

  it('has no button where the lobby has no Ready for this painter, or no wall yet', () => {
    expect(button(render(ready('no-button', null)), 'Ready')).toBeNull()
    expect(button(render(ready(null, null)), 'Ready')).toBeNull()
    expect(button(render({ ...ready('unready', null), locked: false }), 'Ready')).toBeNull()
  })

  it('counts who is Ready with Wait for Ready on, and names a tab it can’t wait for', () => {
    const card = render({ ...ready('unready', 'no-button'), waitForReady: true, collapsed: true })
    expect(card.querySelector('h2')?.textContent).toContain('1 of 2 drafted · 0 of 1 ready')
    expect(card.textContent).toContain('No Ready button')
    // Off, the summary and rows say nothing of it.
    const off = render(ready('unready', 'no-button'))
    expect(off.querySelector('h2')?.textContent).not.toContain('of 1 ready')
    expect(off.textContent).not.toContain('No Ready button')
  })

  it('is a host setting, switched in Settings', () => {
    const intents: CaptureRunIntent[] = []
    const card = render(gathering, intents)
    const toggle = card.querySelector<HTMLInputElement>(
      '[role="switch"][aria-label="Wait for Ready"]',
    )
    expect(toggle?.checked).toBe(false)
    toggle?.click()
    expect(intents).toEqual([{ type: 'set-wait-for-ready', waitForReady: true }])
    expect(render({ ...gathering, canRun: false }).querySelector('[role="switch"]')).toBeNull()
  })
})

it('names the host and the closer under their names', () => {
  const card = render({
    ...gathering,
    canRun: false,
    members: [
      { ...ada, hosts: true, closes: true },
      { ...bea, hosts: false },
    ],
  })
  const rows = [...card.querySelectorAll('[aria-label="Paint order"] li')]
  expect(rows[0]?.textContent).toContain('Host · Closes wall')
  expect(rows[1]?.textContent).not.toContain('Host')
})

describe('whoever runs a lobby', () => {
  it('folds the settings behind their values', () => {
    const card = render({ ...gathering, guards: 1, distribution: 'reserve' })
    const settings = [...card.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (element) => element.textContent?.includes('Settings'),
    )
    expect(settings?.textContent).toContain(
      'Balanced · 2 painters · 1 guard · Reserve · 500 ms · 10 s',
    )
    const grid = card.querySelector<HTMLElement>(`#${settings?.getAttribute('aria-controls')}`)
    expect(grid?.hidden).toBe(true)
    settings?.click()
    flushSync()
    expect(settings?.getAttribute('aria-expanded')).toBe('true')
    expect(grid?.hidden).toBe(false)
  })

  it('chooses how proposals are planned, with a hint for the choice', () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, planMode: 'safe' }, intents)
    const plan = card.querySelector<HTMLElement>(
      '[role="group"][aria-labelledby="capture-run-plan"]',
    )
    const pressed = plan?.querySelector('[aria-pressed="true"]')
    expect(pressed?.textContent?.trim()).toBe('Safe')
    expect(card.querySelector(`#${plan?.getAttribute('aria-describedby')}`)?.textContent).toBe(
      'Pillars, so one cut costs one section.',
    )
    button(card, 'Max capture')?.click()
    expect(intents).toEqual([{ type: 'set-plan-mode', mode: 'max-capture' }])
    expect(button(render({ ...gathering, canRun: false }), 'Max capture')).toBeNull()
  })

  it('steps the stagger by 50 ms within its bounds until the countdown', () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, staggerMs: 500 }, intents)
    expect(card.textContent).toContain('500 ms')
    button(card, 'Shorter stagger')?.click()
    button(card, 'Longer stagger')?.click()
    expect(intents).toEqual([
      { type: 'set-stagger', staggerMs: 450 },
      { type: 'set-stagger', staggerMs: 550 },
    ])
    expect(button(render({ ...gathering, staggerMs: 100 }), 'Shorter stagger')?.disabled).toBe(true)
    // A painter sees no settings, and nobody does once the countdown runs.
    expect(button(render({ ...gathering, canRun: false }), 'Longer stagger')).toBeNull()
    expect(button(render({ ...counting, canRun: true }), 'Longer stagger')).toBeNull()
  })

  it('steps the countdown by a second from 3 s to 30 s', () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, leadMs: 4_000 }, intents)
    expect(card.textContent).toContain('4 s')
    button(card, 'Shorter countdown')?.click()
    button(card, 'Longer countdown')?.click()
    expect(intents).toEqual([
      { type: 'set-lead', leadMs: 3_000 },
      { type: 'set-lead', leadMs: 5_000 },
    ])
    expect(button(render({ ...gathering, leadMs: 3_000 }), 'Shorter countdown')?.disabled).toBe(
      true,
    )
    expect(button(render({ ...gathering, leadMs: 30_000 }), 'Longer countdown')?.disabled).toBe(
      true,
    )
  })

  it('steps the anchor inset by a pixel from 0 to 10 px, and names it in the summary', () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, anchorInset: 3 }, intents)
    const inset = card.querySelector('[role="group"][aria-labelledby="capture-run-inset"]')
    expect(inset?.textContent).toContain('3 px')
    expect(card.querySelector('.settings .summary')?.textContent).toContain('3 px inset')
    button(card, 'Shallower inset')?.click()
    button(card, 'Deeper inset')?.click()
    expect(intents).toEqual([
      { type: 'set-anchor-inset', anchorInset: 2 },
      { type: 'set-anchor-inset', anchorInset: 4 },
    ])
    expect(button(render({ ...gathering, anchorInset: 0 }), 'Shallower inset')?.disabled).toBe(true)
    expect(button(render({ ...gathering, anchorInset: 10 }), 'Deeper inset')?.disabled).toBe(true)
  })

  it('locks in any proposal, saying how many more painters one too long for the lobby needs', () => {
    const intents: CaptureRunIntent[] = []
    const proposal = {
      label: 'Into purple',
      gained: 900,
      pixels: 120,
      needs: 0,
      own: false,
      refused: 0,
      detached: false,
      over: 0,
      spread: false,
      planning: false,
    }
    const card = render(
      {
        ...gathering,
        locked: false,
        proposals: [
          { ...proposal, id: 'fits' },
          { ...proposal, id: 'long', label: 'Into blue', needs: 2 },
        ],
      },
      intents,
    )
    const [fits, long] = [...card.querySelectorAll<HTMLButtonElement>('.plans button')]
    expect(card.textContent).toContain('Needs 2 more painters')
    fits?.click()
    long?.click()
    expect(intents).toEqual([
      { type: 'lock', id: 'fits' },
      { type: 'lock', id: 'long' },
    ])
    // Nothing is locked in yet, so there is no countdown to start.
    expect(button(card, 'Start countdown')).toBeNull()
  })

  it('offers the host a wall of their own to draw, redraw and lock in once it joins up', () => {
    const intents: CaptureRunIntent[] = []
    const planning = { ...gathering, locked: false }
    // Before anything is drawn, even where no proposal fits.
    button(render(planning, intents), 'Draw a wall')?.click()
    const own = {
      id: 'drawn',
      label: 'Your wall into open ground',
      gained: 300,
      pixels: 60,
      needs: 0,
      own: true,
      refused: 0,
      detached: false,
      over: 0,
      spread: false,
      planning: false,
    }
    const card = render({ ...planning, proposals: [own] }, intents)
    // The drawn wall's row has Redraw, so there is no second way to draw one.
    expect(button(card, 'Draw a wall')).toBeNull()
    button(card, 'Redraw')?.click()
    button(card, `Lock in ${own.label}`)?.click()
    button(card, 'Remove wall')?.click()
    expect(intents).toEqual([
      { type: 'draw-wall' },
      { type: 'draw-wall' },
      { type: 'lock', id: 'drawn' },
      { type: 'remove-wall' },
    ])
    // Pixels that won't join up, or a wall that gains nothing, keep it from locking in.
    const loose = render({ ...planning, proposals: [{ ...own, refused: 12 }] })
    expect(loose.textContent).toContain("12 pixels won't touch your territory")
    expect(button(loose, `Lock in ${own.label}`)?.disabled).toBe(true)
    // A drawing that touches the territory nowhere says so in place of its count.
    const detached = render({ ...planning, proposals: [{ ...own, refused: 60, detached: true }] })
    expect(detached.textContent).toContain("Doesn't touch your territory")
    expect(detached.textContent).not.toContain("won't touch")
    expect(button(detached, `Lock in ${own.label}`)?.disabled).toBe(true)
    const empty = render({ ...planning, proposals: [{ ...own, gained: 0 }] })
    expect(button(empty, `Lock in ${own.label}`)?.disabled).toBe(true)
    const long = render({ ...planning, proposals: [{ ...own, needs: 1 }] })
    expect(long.textContent).toContain('Needs 1 more painter')
    expect(button(long, `Lock in ${own.label}`)?.disabled).toBe(false)
    // Past what a lock-in carries, whoever joins: too many pixels, or spread too far.
    const over = render({ ...planning, proposals: [{ ...own, over: 4 }] })
    expect(over.textContent).toContain('Too long: 4 pixels over')
    expect(button(over, `Lock in ${own.label}`)?.disabled).toBe(true)
    const spread = render({ ...planning, proposals: [{ ...own, spread: true }] })
    expect(spread.textContent).toContain('Too spread out: draw it in a smaller area')
    expect(button(spread, `Lock in ${own.label}`)?.disabled).toBe(true)
    // Just redrawn: the numbers are the old drawing's until its plan lands, so it can't lock in.
    const redrawn = render({ ...planning, proposals: [{ ...own, planning: true }] })
    expect(redrawn.textContent).toContain('Planning…')
    expect(redrawn.textContent).not.toContain('Gains')
    expect(button(redrawn, `Lock in ${own.label}`)?.disabled).toBe(true)
    expect(button(redrawn, 'Redraw')?.disabled).toBe(false)
    // Painters who don't run the lobby can't draw one.
    expect(button(render({ ...planning, canRun: false }), 'Draw a wall')).toBeNull()
  })

  it('cancels the locked shape, and starts the countdown only once every leg is drafted', () => {
    const intents: CaptureRunIntent[] = []
    const waiting = render(gathering, intents)
    expect(button(waiting, 'Start countdown')?.disabled).toBe(true)
    button(waiting, 'Cancel proposed shape')?.click()
    const ready = render({ ...gathering, canStart: true }, intents)
    button(ready, 'Start countdown')?.click()
    expect(intents).toEqual([{ type: 'unlock' }, { type: 'go' }])
  })

  it('starts the countdown without a shape before a lock-in, for whoever runs the lobby', () => {
    const intents: CaptureRunIntent[] = []
    const choosing = { ...gathering, locked: false, canStart: true } satisfies CaptureRunModel
    button(render(choosing, intents), 'Start without a shape')?.click()
    expect(intents).toEqual([{ type: 'go' }])
    expect(button(render({ ...choosing, canRun: false }), 'Start without a shape')).toBeNull()
    expect(button(render(gathering), 'Start without a shape')).toBeNull()
  })

  it('lets whoever runs the lobby cancel the countdown, and nobody before it starts', () => {
    const intents: CaptureRunIntent[] = []
    button(
      render({ ...counting, canRun: true, canStop: true }, intents),
      'Cancel countdown',
    )?.click()
    expect(intents).toEqual([{ type: 'stop' }])
    // Past the closing leg's slot the server takes no stop, though the card still counts down.
    expect(button(render({ ...counting, canRun: true }), 'Cancel countdown')).toBeNull()
    expect(button(render(gathering), 'Cancel countdown')).toBeNull()
  })

  it('offers the host the next shape once the capture has finished, and painters not', () => {
    const intents: CaptureRunIntent[] = []
    const finished = { ...gathering, phase: 'done' } satisfies CaptureRunModel
    button(render(finished, intents), 'Plan next shape')?.click()
    expect(intents).toEqual([{ type: 'unlock' }])
    expect(button(render({ ...finished, canRun: false }), 'Plan next shape')).toBeNull()
  })

  it('adds guards up to half the lobby', () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, guards: 2, maxGuards: 3 }, intents)
    button(card, 'More guards')?.click()
    expect(intents).toEqual([{ type: 'set-guards', guards: 3 }])
    expect(button(render({ ...gathering, guards: 3, maxGuards: 3 }), 'More guards')?.disabled).toBe(
      true,
    )
  })

  it('switches the legs to reserve, and marks the painters left without one', () => {
    const intents: CaptureRunIntent[] = []
    const card = render(
      {
        ...gathering,
        distribution: 'reserve',
        members: [ada, { ...bea, closes: true }, { ...ada, id: 'c', name: 'Cy', reserve: true }],
      },
      intents,
    )
    expect(button(card, 'Reserve')?.getAttribute('aria-pressed')).toBe('true')
    button(card, 'Even')?.click()
    expect(intents).toEqual([{ type: 'set-distribution', distribution: 'even' }])
    const rows = [...card.querySelectorAll('.members li')]
    expect(rows.map((row) => row.textContent?.includes('Reserve'))).toEqual([false, false, true])
  })

  it('moves a painter and a guard past the coordinator, who stays on the closing leg', () => {
    const intents: CaptureRunIntent[] = []
    const card = render(
      {
        ...gathering,
        guards: 1,
        members: [ada, { ...bea, closes: true }, { ...ada, id: 'g', name: 'Gil', guard: true }],
      },
      intents,
    )
    const rows = [...card.querySelectorAll('.members li')]
    expect(rows[1]?.textContent).toContain('Closes wall')
    expect(button(card, 'Move Bea up')).toBeNull()
    expect(button(card, 'Move Ada up')?.disabled).toBe(true)
    button(card, 'Move Ada down')?.click()
    button(card, 'Move Gil up')?.click()
    expect(intents).toEqual([
      { type: 'move', id: 'a', by: 1 },
      { type: 'move', id: 'g', by: -1 },
    ])
    expect(button(card, 'Move Gil down')?.disabled).toBe(true)
  })

  it('orders the painters with a leg by latency, showing each round trip it went by', () => {
    const intents: CaptureRunIntent[] = []
    const cy = { ...ada, id: 'c', name: 'Cy' }
    const members = [
      { ...ada, latencyMs: 1_250 },
      cy,
      { ...bea, closes: true, latencyMs: 90 },
      { ...ada, id: 'g', name: 'Gil', guard: true },
    ]
    const card = render({ ...gathering, guards: 1, members }, intents)
    button(card, 'Order by latency')?.click()
    expect(intents).toEqual([{ type: 'order-by-latency' }])
    const roles = [...card.querySelectorAll('.members li')].map(
      (row) => row.querySelector('.role')?.textContent ?? '',
    )
    expect(roles).toEqual(['1,250 ms', '', 'Closes wall · 90 ms', ''])
    // With one painter beside the closer, there is nothing to order; nor for anyone else, nor
    // once the countdown starts.
    const shown = (model: CaptureRunModel) => button(render(model), 'Order by latency') !== null
    expect(
      shown({ ...gathering, members: [ada, { ...bea, closes: true }, members[3] ?? ada] }),
    ).toBe(false)
    expect(shown({ ...gathering, canRun: false, members })).toBe(false)
    expect(shown({ ...gathering, phase: 'countdown', members })).toBe(false)
  })

  it('lets the host give the closing leg to any other member, and painters not at all', async () => {
    const members = [
      ada,
      { ...bea, me: false, closes: true },
      { ...ada, id: 'g', name: 'Gil', guard: true },
    ]
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, guards: 1, members }, intents)
    expect(await actionsFor(card, 'Bea')).not.toContain('Give closing leg')
    await choose(card, 'Ada', 'Give closing leg')
    await choose(card, 'Gil', 'Give closing leg')
    expect(intents).toEqual([
      { type: 'closer', id: 'a' },
      { type: 'closer', id: 'g' },
    ])
    const painter = render({ ...gathering, canRun: false, members })
    expect(button(painter, 'Actions for Ada')).toBeNull()
  })

  it('gives whoever runs the lobby a menu on their own row too', async () => {
    const members = [
      { ...ada, me: true, hosts: true },
      { ...bea, me: false, closes: true },
    ]
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, members }, intents)
    expect(await actionsFor(card, 'Ada')).toEqual(['Give closing leg'])
    await choose(card, 'Ada', 'Give closing leg')
    expect(intents).toEqual([{ type: 'closer', id: 'a' }])
    // An administrator who doesn't host takes it with Take host, never from this menu.
    const admin = render(
      {
        ...gathering,
        canTakeHost: true,
        members: [
          { ...ada, me: true },
          { ...bea, me: false, closes: true, hosts: true },
        ],
      },
      intents,
    )
    expect(await actionsFor(admin, 'Ada')).toEqual(['Give closing leg'])
    // Holding the closing leg, a host has nothing to do on their own row; nor does a painter.
    const closing = render({
      ...gathering,
      members: [
        { ...ada, me: true, hosts: true, closes: true },
        { ...bea, me: false },
      ],
    })
    expect(button(closing, 'Actions for Ada')).toBeNull()
    expect(button(render({ ...gathering, canRun: false, members }), 'Actions for Ada')).toBeNull()
  })

  it('opens a watcher’s own menu from the watcher row, beside the place they left', async () => {
    const wren = { id: 'w', name: 'Wren', colour: 'green', me: false }
    const left = { ...ada, id: 'w', name: 'Wren', drafted: 0, vacant: true }
    const card = render({ ...gathering, members: [ada, left, bea], watchers: [wren] })
    expect(await actionsFor(card, 'Wren')).toEqual(['Kick'])
  })

  it('never offers to move the last painter to watching', async () => {
    // An administrator watching the lobby, with one painter left in it.
    const me = { id: 'me', name: 'Me', colour: 'green', me: true }
    const card = render({ ...gathering, members: [ada], watchers: [me] })
    expect(await actionsFor(card, 'Ada')).not.toContain('Move to watching')
    expect(await actionsFor(render({ ...gathering, watchers: [me] }), 'Ada')).toContain(
      'Move to watching',
    )
  })

  it('kicks anyone else, moves a member to watching, and makes them host, from their row', async () => {
    const watcher = { id: 'w', name: 'Wren', colour: 'green', me: false }
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, watchers: [watcher] }, intents)
    expect(await actionsFor(card, 'Ada')).toEqual([
      'Give closing leg',
      'Make host',
      'Move to watching',
      'Kick',
    ])
    await choose(card, 'Ada', 'Make host')
    await choose(card, 'Ada', 'Move to watching')
    expect(await actionsFor(card, 'Wren')).toEqual(['Kick'])
    await choose(card, 'Wren', 'Kick')
    expect(intents).toEqual([
      { type: 'make-host', id: 'a' },
      { type: 'sideline', id: 'a' },
      { type: 'kick', id: 'w' },
    ])
    // This painter's own row offers only what applies to them, and nobody's while the countdown runs.
    expect(await actionsFor(card, 'Bea')).toEqual(['Give closing leg'])
    expect(button(render({ ...counting, canRun: true }), 'Actions for Ada')).toBeNull()
  })

  it('shows an empty place as left and a late joiner as waiting, with no seat to change on either', async () => {
    const members = [
      { ...ada, drafted: 0, vacant: true },
      { ...bea, closes: true },
      { ...ada, id: 'w', name: 'Wren', drafted: 0, length: 0, waiting: true },
    ]
    const card = render({ ...gathering, members })
    const rows = [...card.querySelectorAll('.members li')]
    expect(rows[0]?.textContent).toContain('Left')
    // Anyone can draft the leg left behind, so its count shows until the countdown.
    expect(rows[0]?.textContent).toContain('0/40')
    const started = render({ ...gathering, phase: 'countdown', members })
    expect(started.querySelector('.members li')?.textContent).not.toContain('0/40')
    expect(rows[2]?.textContent).toContain('Waiting')
    // The bar counts who is in the lobby: the empty place is nobody.
    expect(card.querySelector('h2 button')?.textContent).toContain('2 painters')
    // The empty place can only be filled.
    expect(await actionsFor(card, 'Ada')).toEqual(['Switch with Wren'])
    expect(await actionsFor(card, 'Wren')).not.toContain('Give closing leg')
    for (const name of ['Ada', 'Wren']) expect(button(card, `Move ${name} up`)).toBeNull()
  })
})

describe('switching a place with a waiting painter', () => {
  const wren = { ...ada, id: 'w', name: 'Wren', drafted: 0, length: 0, waiting: true }
  const cy = { ...wren, id: 'c', name: 'Cy' }
  const left = { ...ada, id: 'l', name: 'Lee', drafted: 0, vacant: true }

  it('switches straight to the one painter waiting, on a held place or an empty one', async () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, members: [ada, left, bea, wren] }, intents)
    expect((await actionsFor(card, 'Ada'))[0]).toBe('Switch with Wren')
    expect(await actionsFor(card, 'Lee')).toEqual(['Switch with Wren'])
    expect(await actionsFor(card, 'Wren')).not.toContain('Switch with Wren')
    await choose(card, 'Lee', 'Switch with Wren')
    expect(intents).toEqual([{ type: 'switch', id: 'l', waiting: 'w' }])
  })

  it('lists those waiting to choose from when there are several', async () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...gathering, members: [ada, bea, wren, cy] }, intents)
    await choose(card, 'Ada', 'Switch with…')
    await tick()
    const menu = card.querySelector('[role="menu"][aria-label="Switch Ada with"]')
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
    expect(items.map((item) => item.textContent)).toEqual(['Wren', 'Cy'])
    expect(document.activeElement).toBe(items[0])
    items[1]?.click()
    expect(intents).toEqual([{ type: 'switch', id: 'a', waiting: 'c' }])
    // Opened again, the menu starts from the row's actions.
    expect((await actionsFor(card, 'Ada'))[0]).toBe('Switch with…')
  })

  it('is only for whoever runs the lobby, with a wall locked in, before the countdown', async () => {
    const members = [ada, left, bea, wren]
    expect(await actionsFor(render({ ...gathering, members, locked: false }), 'Ada')).not.toContain(
      'Switch with Wren',
    )
    expect(button(render({ ...gathering, members, locked: false }), 'Actions for Lee')).toBeNull()
    expect(button(render({ ...gathering, members, canRun: false }), 'Actions for Lee')).toBeNull()
    expect(button(render({ ...counting, members, canRun: true }), 'Actions for Lee')).toBeNull()
  })
})

describe('Take host', () => {
  it('shows only when the painter can take it, and asks for it', () => {
    const intents: CaptureRunIntent[] = []
    button(render({ ...gathering, canTakeHost: true }, intents), 'Take host')?.click()
    expect(intents).toEqual([{ type: 'take-host' }])
    expect(button(render(gathering), 'Take host')).toBeNull()
  })
})

describe('Show my line', () => {
  it('appears only once Caelestis can fly the map without reloading the page', () => {
    const intents: CaptureRunIntent[] = []
    const card = render({ ...counting, phase: 'gathering' }, intents)
    button(card, 'Show my line')?.click()
    expect(intents).toEqual([{ type: 'show-line' }])
    expect(
      button(render({ ...counting, phase: 'gathering', canShowLine: false }), 'Show my line'),
    ).toBeNull()
  })
})

describe('a private lobby', () => {
  it('shows its code to everyone in it, with a new code for whoever runs it', () => {
    const intents: CaptureRunIntent[] = []
    const painting = render({ ...gathering, canRun: false, code: 'ABCDEF' })
    expect(painting.querySelector('.code-share')?.textContent).toContain('ABCDEF')
    expect(button(painting, 'Copy code')).not.toBeNull()
    expect(button(painting, 'New code')).toBeNull()
    button(render({ ...gathering, code: 'ABCDEF' }, intents), 'New code')?.click()
    expect(intents).toEqual([{ type: 'new-code' }])
    expect(render(gathering).querySelector('.code-share')).toBeNull()
  })
})
