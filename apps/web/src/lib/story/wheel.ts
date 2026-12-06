/**
 * Mouse wheel and trackpad zoom as Wplace's map, MapLibre, does it. A step zooms by
 * 2 / (1 + e^-|delta × rate|): never more than 2×, a mouse notch about 1.1×. Mouse notches ease
 * over a moment, each one carrying on at the speed the last had reached; trackpads, which send many
 * small deltas, follow the fingers. The zoom keys ease the same way, as Wplace's keyboard handler.
 */

/** Chrome on macOS sends mouse wheel deltas in multiples of this. */
const NOTCH = 4.000244140625
const WHEEL_RATE = 1 / 450
const TRACKPAD_RATE = 1 / 100
/** How long one mouse notch eases its zoom for. */
const EASE_MS = 200
/** MapLibre starts a notch's ease this far in, so its first frame already moves. */
const EASE_LEAD_MS = 5
/** How long a zoom key eases its zoom for, and how. */
const KEY_MS = 300
const KEY_EASE: Easing = (t) => t * (2 - t)
/** After this long without wheel events, a gesture's kind is decided afresh. */
const KIND_GAP_MS = 400
/** How long a fresh, unclear event waits for a fast follower that would mark a trackpad. */
const KIND_WAIT_MS = 40
/** `WheelEvent.DOM_DELTA_LINE`, and the pixels one such line stands for. */
const DOM_DELTA_LINE = 1
const LINE_PX = 40

type Easing = (t: number) => number

/** A CSS `cubic-bezier` timing curve. Outside 0 to 1 it holds its end values. */
const cubicBezier = (x1: number, y1: number, x2: number, y2: number): Easing => {
  const at = (p1: number, p2: number, t: number) =>
    3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3
  return (x) => {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 24; i++) {
      const t = (lo + hi) / 2
      if (at(x1, x2, t) < x) lo = t
      else hi = t
    }
    return at(y1, y2, (lo + hi) / 2)
  }
}

const EASE = cubicBezier(0.25, 0.1, 0.25, 1)

export class WheelZoom {
  #kind: 'wheel' | 'trackpad' | undefined
  #last = Number.NEGATIVE_INFINITY
  #held: { delta: number; at: number } | undefined
  #ease:
    | {
        by: 'wheel' | 'key'
        from: number
        to: number
        start: number
        duration: number
        curve: Easing
      }
    | undefined
  #lastCurve: { start: number; curve: Easing } | undefined

  /** `bound` keeps a cell size inside the zoom's limits. */
  constructor(readonly bound: (cellSize: number) => number) {}

  /** Whether a notch's or key's zoom is easing, so the view is moving and should not settle yet. */
  get easing() {
    return this.#ease !== undefined
  }

  /** Takes a wheel event at `now`. Returns the cell size a trackpad jumps to; a notch eases in `frame`. */
  wheel(
    event: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'shiftKey'>,
    cellSize: number,
    now: number,
  ) {
    const delta = event.deltaMode === DOM_DELTA_LINE ? event.deltaY * LINE_PX : event.deltaY
    const gap = now - this.#last
    this.#last = now
    if (delta === 0) return
    const step = event.shiftKey ? delta / 4 : delta
    if (delta % NOTCH === 0) this.#kind = 'wheel'
    else if (Math.abs(delta) < 4) this.#kind = 'trackpad'
    else if (gap > KIND_GAP_MS) {
      this.#kind = undefined
      this.#held = { delta: step, at: now }
      return
    } else this.#kind ??= Math.abs(gap * delta) < 200 ? 'trackpad' : 'wheel'
    const held = this.#held?.delta ?? 0
    this.#held = undefined
    return this.#step(held + step, cellSize, now)
  }

  /** Takes a zoom key at `now`: `factor` times the current zoom, eased in `frame`. */
  key(factor: number, cellSize: number, now: number) {
    this.#held = undefined
    const to = this.bound(cellSize * factor)
    this.#ease = { by: 'key', from: cellSize, to, start: now, duration: KEY_MS, curve: KEY_EASE }
  }

  /** The cell size at `now` while a notch or key eases, else undefined. */
  frame(cellSize: number, now: number): number | undefined {
    const held = this.#held
    if (held && now - held.at >= KIND_WAIT_MS) {
      this.#held = undefined
      this.#kind = 'wheel'
      this.#step(held.delta, cellSize, held.at)
    }
    const ease = this.#ease
    if (!ease) return
    const t = Math.max(0, Math.min(1, (now - ease.start) / ease.duration))
    if (t === 1) this.#ease = undefined
    return ease.from * (ease.to / ease.from) ** ease.curve(t)
  }

  /** Drops a notch under way, when another gesture takes the zoom. */
  stop() {
    this.#ease = undefined
    this.#held = undefined
  }

  #step(delta: number, cellSize: number, now: number) {
    const rate = this.#kind === 'wheel' && Math.abs(delta) > NOTCH ? WHEEL_RATE : TRACKPAD_RATE
    const scale = 2 / (1 + Math.exp(-Math.abs(delta * rate)))
    const factor = delta > 0 ? 1 / scale : scale
    if (this.#kind !== 'wheel') {
      this.#ease = undefined
      return this.bound(cellSize * factor)
    }
    // Notches add up; a notch that cuts into a key's ease starts from where the view is.
    const base = this.#ease?.by === 'wheel' ? this.#ease.to : cellSize
    const to = this.bound(base * factor)
    this.#ease = {
      by: 'wheel',
      from: cellSize,
      to,
      start: now - EASE_LEAD_MS,
      duration: EASE_MS,
      curve: this.#curve(now),
    }
  }

  /** A notch mid-ease starts at the speed the last one had reached, so a run of notches flows. */
  #curve(now: number): Easing {
    const last = this.#lastCurve
    let curve = EASE
    if (last) {
      const t = (now - last.start) / EASE_MS
      const slope = last.curve(t + 0.01) - last.curve(t)
      const x = (0.27 / Math.sqrt(slope * slope + 0.0001)) * 0.01
      curve = cubicBezier(x, Math.sqrt(0.0729 - x * x), 0.25, 1)
    }
    this.#lastCurve = { start: now, curve }
    return curve
  }
}
