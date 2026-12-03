import {
  fadeProgress,
  PRESENCE_VIEWPORT_MIN_MS,
  presenceColour,
  presenceMotionProgress,
} from '@caelestis/shared'
import { ALLIANCE_CENTRE, type Painter } from './world.js'

/**
 * Other painters' screens on the friends slide, moving as a painter's own presence updates moved
 * when recorded on Wplace (docs/research/presence-motion.md). People do not glide: they pan and
 * zoom in bursts of a few updates, 300ms apart, and stop between bursts. So each painter follows a
 * script of published updates, held between them, and each update glides in with the userscript's
 * own curve, as peers' viewports do in the extension.
 */

/** A Wplace screen's aspect, as painters' viewports report it. */
const ASPECT = 1.73
const TICK = PRESENCE_VIEWPORT_MIN_MS
/** How far a wanderer roams from home, in cells, before heading back. */
const STRAY = 140
/** How long a script runs before it starts over. */
const LOOP_MS = 120_000

/** One published update: where the screen is centred, how far out, and whether they paint. */
interface Update {
  readonly at: number
  readonly x: number
  readonly y: number
  /** Width in cells. */
  readonly w: number
  readonly painting: boolean
}

export interface Viewport {
  readonly name: string
  readonly colour: Painter['colour']
  /** In cells, fractional while it moves. */
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly opacity: number
  /** Browsing (dashed, dotted) or painting (solid, striped). */
  readonly painting: boolean
}

/** A tiny seeded random source, so every visit sees the same painters. */
const random = (seed: number) => {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

/** A friend's visit: arrive zoomed out, pan to the claim in a burst, zoom in in a burst, paint. */
function friendScript(claim: Painter['claim'], from: { x: number; y: number }, seed: number) {
  const next = random(seed)
  const cx = claim.x + claim.w / 2
  const cy = claim.y + claim.h / 2
  const paintW = Math.max(claim.w * 1.2, claim.h * ASPECT * 1.1)
  const updates: Update[] = [
    { at: 0, x: cx + from.x, y: cy + from.y, w: paintW * 2.6, painting: false },
  ]
  const push = (gap: number, change: Partial<Update>) => {
    const last = updates[updates.length - 1] as Update
    updates.push({ ...last, ...change, at: last.at + gap })
  }
  // Look around, then pan over in a burst.
  push(700 + next() * 500, { x: cx + from.x * 0.55, y: cy + from.y * 0.55 })
  push(TICK, { x: cx + from.x * 0.15, y: cy + from.y * 0.15 })
  push(TICK, { x: cx, y: cy })
  // Zoom in in a burst, settle, start painting.
  push(500 + next() * 400, { w: paintW * 1.6 })
  push(TICK, { w: paintW })
  push(600 + next() * 300, { painting: true })
  // While painting, an occasional nudge.
  for (let n = 0; n < 12; n++) {
    push(5000 + next() * 4000, { x: cx + (next() - 0.5) * 4, y: cy + (next() - 0.5) * 2 })
  }
  return updates
}

/**
 * Someone else on the map, minding their own business: bursts of panning and zooming, pauses,
 * and now and then a while spent painting in one place.
 */
function wandererScript(home: { x: number; y: number }, seed: number) {
  const next = random(seed)
  const base = 24
  const updates: Update[] = [
    { at: 0, x: home.x, y: home.y, w: base * (1 + next() * 2), painting: false },
  ]
  const push = (gap: number, change: Partial<Update>) => {
    const last = updates[updates.length - 1] as Update
    updates.push({ ...last, ...change, at: last.at + gap })
  }
  while ((updates[updates.length - 1] as Update).at < LOOP_MS) {
    const last = updates[updates.length - 1] as Update
    const roll = next()
    if (roll < 0.45) {
      // A pan: two to four updates, each a quarter to half a screen, roughly one way; heading
      // home when they have strayed, so wanderers stay around the alliance.
      const away = Math.hypot(last.x - home.x, last.y - home.y)
      const homeward = Math.atan2(home.y - last.y, home.x - last.x)
      const angle = away > STRAY ? homeward + (next() - 0.5) : next() * Math.PI * 2
      const steps = 2 + Math.floor(next() * 3)
      for (let n = 0; n < steps; n++) {
        const step = last.w * (0.25 + next() * 0.25)
        const now = updates[updates.length - 1] as Update
        push(n === 0 ? 0 : TICK, {
          x: now.x + Math.cos(angle) * step,
          y: now.y + Math.sin(angle) * step * 0.7,
          painting: false,
        })
      }
    } else if (roll < 0.8) {
      // A zoom: one to three updates, in by half to two thirds or out by half again to double.
      const zoomIn = last.w > base * 3 || (last.w > base && next() < 0.5)
      const steps = 1 + Math.floor(next() * 3)
      for (let n = 0; n < steps; n++) {
        const now = updates[updates.length - 1] as Update
        const ratio = zoomIn ? 0.5 + next() * 0.2 : 1.5 + next() * 0.5
        push(n === 0 ? 0 : TICK, { w: Math.min(base * 5, Math.max(base * 0.7, now.w * ratio)) })
      }
    } else if (last.w <= base * 1.3) {
      // Paint for a while in one place.
      push(0, { painting: true })
      push(4000 + next() * 8000, { painting: false })
    }
    // Then a pause, as long as most of what a person does on the map.
    push(800 + next() * 2600, {})
  }
  return updates
}

/** The update in force at `at`: the last published at or before it. */
const updateAt = (updates: readonly Update[], at: number): Update => {
  let found = updates[0] as Update
  for (const update of updates) {
    if (update.at > at) break
    found = update
  }
  return found
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

export interface Peer {
  readonly name: string
  readonly colour: Painter['colour']
  /** When they appear, after the slide comes into view. */
  readonly start: number
  readonly updates: readonly Update[]
  /** When they start painting, for a friend; others never draft. */
  readonly paintsAt?: number
}

/** The three friends with claims, scripted to their claims. */
export const friendPeers = (painters: readonly Painter[]): Peer[] =>
  painters.map((painter, index) => {
    const from = [
      { x: -40, y: 20 },
      { x: 36, y: 24 },
      { x: -24, y: -30 },
    ][index] ?? { x: 0, y: 0 }
    const updates = friendScript(painter.claim, from, 31 + index)
    return {
      name: painter.name,
      colour: painter.colour,
      start: index * 280,
      updates,
      paintsAt: updates.find((update) => update.painting)?.at ?? 0,
    }
  })

/** Handles for the other painters around the alliance, and Wplace user ids that colour them. */
const WANDERERS = [
  ['mossbit', 4_810_031],
  ['kestrel', 4_810_036],
  ['tidepool', 4_810_033],
  ['juniper', 4_810_043],
  ['orbit', 4_810_028],
  ['sable', 4_810_039],
  ['wren', 4_810_042],
  ['cobalt', 4_810_035],
  ['nova', 4_810_030],
  ['pixie', 4_810_041],
] as const

/** Other painters scattered around the alliance's stretch of sky, to find by looking around. */
export const wandererPeers = (): Peer[] => {
  const next = random(97)
  return WANDERERS.map(([name, id], index) => {
    const angle = next() * Math.PI * 2
    const distance = 90 + next() * 260
    const home = {
      x: ALLIANCE_CENTRE.x + Math.cos(angle) * distance,
      y: ALLIANCE_CENTRE.y + Math.sin(angle) * distance * 0.7,
    }
    return {
      name,
      colour: presenceColour(id).rgb,
      start: 400 + index * 350,
      updates: wandererScript(home, 211 + index * 7),
    }
  })
}

/** Where each peer's screen is drawn `elapsed` ms after the slide came into view; it may be Infinity. */
export function viewportsAt(peers: readonly Peer[], elapsed: number): Viewport[] {
  return peers.flatMap((peer) => {
    const local = elapsed - peer.start
    if (local < 0) return []
    const { name, colour, updates } = peer
    if (!Number.isFinite(local)) {
      const settled = updateAt(updates, peer.paintsAt ?? 0)
      return [{ name, colour, ...rect(settled), opacity: 1, painting: settled.painting }]
    }
    const time = peer.paintsAt === undefined ? local % LOOP_MS : local
    // The update last published, gliding in from the one before it.
    const at = Math.floor(time / TICK) * TICK
    const from = rect(updateAt(updates, at - TICK))
    const toUpdate = updateAt(updates, at)
    const to = rect(toUpdate)
    const t = presenceMotionProgress(time - at)
    return [
      {
        name,
        colour,
        x: lerp(from.x, to.x, t),
        y: lerp(from.y, to.y, t),
        w: lerp(from.w, to.w, t),
        h: lerp(from.h, to.h, t),
        opacity: fadeProgress(local),
        painting: toUpdate.painting,
      },
    ]
  })
}

const rect = ({ x, y, w }: Update) => {
  const h = w / ASPECT
  return { x: x - w / 2, y: y - h / 2, w, h }
}
