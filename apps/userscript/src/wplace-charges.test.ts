// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { wplaceTraffic } from '../test/wplace-traffic.js'
import type { RequestRoute } from './page-requests.js'
import { observePaintRequests } from './paint-requests.js'
import { observeAccountReads } from './wplace-account.js'
import {
  type ChargeLedger,
  chargeForecast,
  chargesOf,
  EMPTY_LEDGER,
  forgetCharges,
  formatCountdown,
  installChargeSpending,
  observeCharges,
  onChargesChange,
  reconcileCharges,
  resetCharges,
} from './wplace-charges.js'

const routes = vi.hoisted((): RequestRoute[] => [])
vi.mock('./page-requests.js', () => ({
  observePageRequests: (route: RequestRoute) => {
    routes.push(route)
    return () => {}
  },
}))

// Installed once: listeners outlive each test's reset.
observeAccountReads()
observePaintRequests()
installChargeSpending()

afterEach(() => {
  resetCharges()
  vi.useRealTimers()
})

describe('charges and /me reads in any order', () => {
  const charges = (count: number) => ({ count, max: 60, cooldownMs: 30_000 })

  // The clock is frozen throughout: only the order of events tells them apart.
  it('spends a paint whose overlapping /me still reports the balance from before it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    const reply = page.paint(4)
    // Wplace reads /me while the paint is on its way, and the server hasn't spent it yet.
    await page.readMe({ charges: charges(10) })
    await reply()
    expect(chargeForecast()?.count).toBe(6)
  })

  it('spends a paint sent before the first read, which reports the balance from before it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    const reply = page.paint(4)
    await page.readMe({ id: 1, charges: charges(10) })
    await reply()
    expect(chargeForecast()?.count).toBe(6)
  })

  it('reads one paint low when an overlapping /me already spent it, until the next read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    const reply = page.paint(4)
    // This time the server spent it before answering /me: the client can't tell the difference.
    await page.readMe({ charges: charges(6) })
    await reply()
    expect(chargeForecast()?.count).toBe(2)
    // Requested after the reply arrived, the next read surely includes the paint.
    await page.readMe({ charges: charges(6) })
    expect(chargeForecast()?.count).toBe(6)
  })

  it('keeps spent only the pixels the server accepted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    await page.paint(4)(1)
    expect(chargeForecast()?.count).toBe(9)
  })

  it('never spends twice a paint answered before /me was requested', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    await page.paint(4)()
    expect(chargeForecast()?.count).toBe(6)
    await page.readMe({ charges: charges(6) })
    expect(chargeForecast()?.count).toBe(6)

    // A paint sent after that read spends from it.
    await page.paint(4)()
    expect(chargeForecast()?.count).toBe(2)
  })

  it('ignores a /me answered after a read that was requested later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    const before = page.requestMe()
    await page.paint(4)()
    // Requested after the reply, this read surely includes the paint.
    await page.readMe({ charges: charges(6) })
    expect(chargeForecast()?.count).toBe(6)
    // The read requested before the paint answers last, with the balance from before it.
    await before({ charges: charges(10) })
    expect(chargeForecast()?.count).toBe(6)
  })

  it("ignores the previous account's late reply", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ id: 1, charges: charges(10) })
    const late = page.requestMe()
    // Another account signs in, reads /me and paints before the first account's read answers.
    await page.readMe({ id: 2, charges: charges(7) })
    await page.paint(4)()
    expect(chargeForecast()?.count).toBe(3)
    await late({ id: 1, charges: charges(10) })
    expect(chargeForecast()?.count).toBe(3)
  })

  it('spends a paint either account may have sent from the new one, until its next read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ id: 1, charges: charges(10) })
    const reply = page.paint(4)
    // Another account reads /me while the paint is on its way: either account may have sent it.
    await page.readMe({ id: 2, charges: charges(10) })
    await reply()
    expect(chargeForecast()?.count).toBe(6)
    await page.readMe({ id: 2, charges: charges(10) })
    expect(chargeForecast()?.count).toBe(10)
  })

  it('keeps an overlapping paint spent when a later overlapping /me replaces the reading', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const page = wplaceTraffic(routes)
    await page.readMe({ charges: charges(10) })
    const reply = page.paint(4)
    const first = page.requestMe()
    const second = page.requestMe()
    await first({ charges: charges(10) })
    await reply()
    expect(chargeForecast()?.count).toBe(6)
    // Requested before the reply arrived, the second read may not include the paint either.
    await second({ charges: charges(10) })
    expect(chargeForecast()?.count).toBe(6)
  })
})

/**
 * A small model of Wplace's server, against which every ordering of its events is checked. Each
 * paint is sent, applied by the server, then answered; each `/me` read is requested, snapshotted
 * by the server, then answered. The account may switch once: reads requested and paints sent after
 * the switch belong to the second account. Paints and reads are interchangeable among themselves,
 * so the n-th is always sent or requested before the n+1-th, which drops only mirror images.
 */
describe('every interleaving of paints, /me reads and an account switch', () => {
  const START: Readonly<Record<number, number>> = { 1: 10, 2: 7 }
  const SIZES = [4, 2]
  /** Each paint's submission identity, the same in every ordering. */
  const IDENTITIES = SIZES.map(() => ({}))
  /** No regeneration: the clock never moves. */
  const reading = { max: 100, cooldownMs: 30_000, at: 0 }

  interface Paint {
    readonly size: number
    readonly stage: number
    readonly account: number
    readonly sent: number
    readonly applied: number
    readonly answered: number | null
  }
  interface Read {
    readonly stage: number
    readonly account: number
    readonly requested: number
    readonly snapshot: number
    readonly count: number
  }
  interface World {
    readonly ledger: ChargeLedger
    /** The client's event counter, as `nextPixelObservation` keeps it. */
    readonly order: number
    /** The server's clock, which orders paints applied against reads snapshotted. */
    readonly step: number
    readonly session: number
    readonly switched: boolean
    readonly balance: Readonly<Record<number, number>>
    readonly paints: readonly Paint[]
    readonly reads: readonly Read[]
  }

  const replace = <T>(items: readonly T[], index: number, item: T): T[] =>
    items.map((each, i) => (i === index ? item : each))

  /** Why `world` breaks the invariant, or null when it holds. */
  const violation = (world: World): string | null => {
    const arrived = world.reads.filter((read) => read.stage === 3)
    const forecast = chargesOf(world.ledger, 0)
    if (arrived.length === 0) return forecast === null ? null : 'a forecast before any read arrived'
    const held = arrived.reduce((a, b) => (b.requested > a.requested ? b : a))
    if (forecast === null) return 'no forecast after a read arrived'
    if (world.ledger.reading?.requested !== held.requested) return 'not showing the newest read'
    const truth = world.balance[held.account] ?? 0
    if (forecast.count > truth) return `${forecast.count} charges, above the true ${truth}`
    // What the forecast may lawfully spend beyond the truth, once per paint: a paint in flight,
    // one the reading has that the client can't know it has, or one that may be either account's.
    let leeway = 0
    for (const paint of world.paints) {
      if (paint.stage === 0) continue
      if (paint.stage === 1) leeway += paint.size
      else if (paint.account === held.account) {
        const inReading = paint.applied < held.snapshot
        const known = paint.answered !== null && paint.answered < held.requested
        if (inReading && !known) leeway += paint.size
      } else {
        const known = arrived.some(
          (read) => read.account === paint.account && read.requested > paint.sent,
        )
        if (!known) leeway += paint.size
      }
    }
    if (forecast.count < truth - leeway)
      return `${forecast.count} charges, a paint spent twice (true ${truth}, leeway ${leeway})`
    return null
  }

  /** Every next event `world` allows, each with the world after it. */
  const next = function* (world: World): Generator<[string, World]> {
    const order = world.order + 1
    const step = world.step + 1
    for (const [i, paint] of world.paints.entries()) {
      const identity = IDENTITIES[i] ?? {}
      if (paint.stage === 0 && world.paints[i - 1]?.stage !== 0) {
        const sent = { ...paint, stage: 1, account: world.session, sent: order }
        yield [
          `send paint ${i}`,
          {
            ...world,
            order,
            paints: replace(world.paints, i, sent),
            ledger: reconcileCharges(world.ledger, {
              kind: 'sent',
              identity,
              painted: paint.size,
              order,
              at: 0,
            }),
          },
        ]
      } else if (paint.stage === 1) {
        const balance = {
          ...world.balance,
          [paint.account]: (world.balance[paint.account] ?? 0) - paint.size,
        }
        yield [
          `apply paint ${i}`,
          {
            ...world,
            step,
            balance,
            paints: replace(world.paints, i, { ...paint, stage: 2, applied: step }),
          },
        ]
      } else if (paint.stage === 2) {
        yield [
          `answer paint ${i}`,
          {
            ...world,
            order,
            paints: replace(world.paints, i, { ...paint, stage: 3, answered: order }),
            ledger: reconcileCharges(world.ledger, {
              kind: 'answered',
              identity,
              order,
              painted: null,
            }),
          },
        ]
      }
    }
    for (const [j, read] of world.reads.entries()) {
      if (read.stage === 0 && world.reads[j - 1]?.stage !== 0) {
        const requested = { ...read, stage: 1, account: world.session, requested: order }
        yield [`request read ${j}`, { ...world, order, reads: replace(world.reads, j, requested) }]
      } else if (read.stage === 1) {
        const count = world.balance[read.account] ?? 0
        const snapped = { ...read, stage: 2, snapshot: step, count }
        yield [`snapshot read ${j}`, { ...world, step, reads: replace(world.reads, j, snapped) }]
      } else if (read.stage === 2) {
        const answer = {
          ...reading,
          count: read.count,
          requested: read.requested,
          account: read.account,
        }
        yield [
          `answer read ${j}`,
          {
            ...world,
            order,
            reads: replace(world.reads, j, { ...read, stage: 3 }),
            ledger: reconcileCharges(world.ledger, { kind: 'read', reading: answer }),
          },
        ]
      }
    }
    if (world.switched === false && world.session === 1)
      yield ['switch account', { ...world, session: 2, switched: true }]
  }

  /**
   * Walks every ordering from `world`, checking the invariant after each event and, once every
   * event has happened, that a final read brings the forecast to the truth. Returns how many
   * complete orderings it walked.
   */
  const explore = (world: World, trail: string[]): number => {
    let walked = 0
    let leaf = true
    for (const [label, after] of next(world)) {
      leaf = false
      trail.push(label)
      const broken = violation(after)
      if (broken !== null) throw new Error(`${broken} after: ${trail.join(', ')}`)
      walked += explore(after, trail)
      trail.pop()
    }
    if (!leaf) return walked
    const final = {
      ...reading,
      count: world.balance[world.session] ?? 0,
      requested: world.order + 1,
      account: world.session,
    }
    const settled = chargesOf(reconcileCharges(world.ledger, { kind: 'read', reading: final }), 0)
    if (settled?.count !== final.count)
      throw new Error(`${settled?.count} after a final read of ${final.count}: ${trail.join(', ')}`)
    return 1
  }

  const start = (paints: number, reads: number, switching: boolean): World => ({
    ledger: EMPTY_LEDGER,
    order: 0,
    step: 0,
    session: 1,
    // A world without a switch has already used it.
    switched: !switching,
    balance: START,
    paints: SIZES.slice(0, paints).map((size) => ({
      size,
      stage: 0,
      account: 0,
      sent: 0,
      applied: 0,
      answered: null,
    })),
    reads: Array.from({ length: reads }, () => ({
      stage: 0,
      account: 0,
      requested: 0,
      snapshot: 0,
      count: 0,
    })),
  })

  // Up to 13 events: 2,174,640 orderings in all, each checked after every event. The counts pin
  // the search, so a narrower one fails rather than passing on less. The largest search takes
  // about a second here and several on a shared CI runner.
  const EXHAUSTIVE_TIMEOUT_MS = 60_000
  it.each([
    [1, 1, false, 20],
    [1, 2, false, 840],
    [1, 3, false, 61_600],
    [2, 1, false, 840],
    [2, 2, false, 92_400],
    [1, 1, true, 140],
    [1, 2, true, 8_400],
    [1, 3, true, 800_800],
    [2, 1, true, 8_400],
    [2, 2, true, 1_201_200],
  ])(
    '%i paints, %i reads, switching accounts %s: %i orderings',
    (paints, reads, switching, count) => {
      expect(explore(start(paints, reads, switching), [])).toBe(count)
    },
    EXHAUSTIVE_TIMEOUT_MS,
  )
})

describe('charge forecast', () => {
  it('projects regeneration from one reading', () => {
    expect(observeCharges({ count: 10.5, max: 60, cooldownMs: 30_000 }, 0)).toBe(true)

    expect(chargeForecast(0)).toMatchObject({
      count: 10.5,
      max: 60,
      full: false,
      fullInMs: 1_485_000,
    })
    expect(chargeForecast(60_000)?.count).toBe(12.5)
    expect(chargeForecast(10_000_000)).toMatchObject({
      count: 60,
      max: 60,
      full: true,
      fullInMs: 0,
    })
  })

  it('spends a paint from the count regenerated until it was sent, and gives back a refused one', () => {
    const identity = {}
    const read = reconcileCharges(EMPTY_LEDGER, {
      kind: 'read',
      reading: { count: 10, max: 60, cooldownMs: 30_000, at: 0, requested: 1, account: 1 },
    })
    const sent = reconcileCharges(read, {
      kind: 'sent',
      identity,
      painted: 4,
      order: 2,
      at: 30_000,
    })
    expect(chargesOf(sent, 30_000)?.count).toBe(7)
    expect(chargesOf(reconcileCharges(sent, { kind: 'refused', identity }), 30_000)?.count).toBe(11)
  })

  it('forgets the reading and tells listeners once', () => {
    const changed = vi.fn()
    onChargesChange(changed)
    observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, 0)
    forgetCharges()
    forgetCharges()

    expect(chargeForecast()).toBeNull()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('ignores readings that are missing or malformed', () => {
    expect(observeCharges(undefined)).toBe(false)
    expect(observeCharges({ count: 'ten', max: 60, cooldownMs: 30_000 })).toBe(false)
    expect(observeCharges({ count: 1, max: 0, cooldownMs: 30_000 })).toBe(false)
    expect(chargeForecast()).toBeNull()
  })

  it('formats countdowns rounded up to the second', () => {
    expect(formatCountdown(0)).toBe('0:00')
    expect(formatCountdown(1)).toBe('0:01')
    expect(formatCountdown(1_485_000)).toBe('24:45')
    expect(formatCountdown(3_661_000)).toBe('1:01:01')
  })
})
