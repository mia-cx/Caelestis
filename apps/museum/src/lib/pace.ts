/**
 * Paces everything the page draws, so a machine too slow for it stays usable: a long frame on
 * a graphics chip holds up every other window until it is done, and frames started one after
 * another leave those windows nothing.
 *
 * It stands in for the page's `requestAnimationFrame`, which the player, the street map and the
 * interface all draw from. Once frames take longer than a 60 Hz screen shows them, none starts
 * before the graphics chip has finished the last one, and each is followed by a rest, as long as
 * the frame itself once they take twice that. A machine that keeps up draws as it would without.
 * Playback runs by the clock, so it then shows fewer frames at the same speed.
 */

/** The longest a frame may take without a rest after it, in milliseconds. */
const SMOOTH_MS = 1000 / 60
/** The longest rest, in milliseconds, so the page still answers on the slowest machine. */
const MOST_REST_MS = 1000
/** How long to wait to hear that a frame is finished, in milliseconds: a graphics device that
 * was lost may never say. */
const MOST_WAIT_MS = 2000
/** Handles start past any the browser itself gives out. */
const FIRST_HANDLE = 2 ** 30

/** Something that draws in the page's frames. */
export type Drawing = {
  /** Whether it drew since this was last asked. */
  drew: () => boolean
  /** Marks all it has given the graphics chip so far; what it returns tells whether that is
   * finished. */
  mark: () => () => boolean
}

/** A frame drawn. */
type Frame = {
  marks: (() => boolean)[]
  began: number
  /** How long its script ran, in milliseconds. */
  script: number
  /** It was asked after before it had finished. */
  late: boolean
}

type Frames = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>

/** `requestAnimationFrame` and its cancel, running what they are asked for in frames of
 * `native`'s as `drawings` allow. */
export function pacedFrames(native: Frames, drawings: Iterable<Drawing>): Frames {
  let waiting = new Map<number, FrameRequestCallback>()
  let handle = FIRST_HANDLE
  /** A frame is asked for, waits for one before it, or rests. */
  let held = false
  /** The frames drawn that aren't known to be finished, oldest first. */
  const unfinished: Frame[] = []
  /** How long the last finished frame took, and the quicker of the last two, in milliseconds:
   * one slow frame among quick ones, as when a page of the map comes in, changes nothing. */
  let last = 0
  let usual = 0

  const next = () => {
    held = waiting.size > 0
    if (held) native.requestAnimationFrame(run)
  }

  /** Takes in the frames that have finished. Whether any has. */
  const settle = () => {
    const before = unfinished.length
    for (let frame = unfinished[0]; frame; frame = unfinished[0]) {
      const since = performance.now() - frame.began
      if (since < MOST_WAIT_MS && !frame.marks.every((mark) => mark())) {
        frame.late = true
        break
      }
      unfinished.shift()
      // Finished when first asked, only its script can have been slow.
      const took = frame.late ? since : frame.script
      usual = Math.min(took, last)
      last = took
    }
    return unfinished.length < before
  }

  const run = async (now: number) => {
    let settled = settle()
    while (unfinished.length > (usual > SMOOTH_MS ? 0 : 1)) {
      await after(0)
      settled = settle() || settled
    }
    const rest = Math.min(usual, 2 * (usual - SMOOTH_MS), MOST_REST_MS)
    if (settled && rest > 0) {
      await after(rest)
      return next()
    }
    const began = performance.now()
    const callbacks = waiting
    waiting = new Map()
    for (const callback of callbacks.values()) {
      try {
        callback(now)
      } catch (error) {
        reportError(error)
      }
    }
    const marks = [...drawings].filter((drawing) => drawing.drew()).map((drawing) => drawing.mark())
    if (marks.length) {
      unfinished.push({ marks, began, script: performance.now() - began, late: false })
    }
    next()
  }

  return {
    requestAnimationFrame(callback) {
      waiting.set(++handle, callback)
      if (!held) next()
      return handle
    },
    cancelAnimationFrame(id) {
      if (!waiting.delete(id)) native.cancelAnimationFrame(id)
    },
  }
}

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const paced = new Set<Drawing>()

/** Paces the page's frames by `drawing` too. */
export function pace(drawing: Drawing) {
  if (!paced.size) {
    const native = {
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    }
    Object.assign(window, pacedFrames(native, paced))
  }
  paced.add(drawing)
}

/** Marks all `canvas`'s WebGL2 context has given the graphics chip so far. */
export function markWebgl(canvas: HTMLCanvasElement): () => boolean {
  const gl = canvas.getContext('webgl2')
  let fence = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  gl?.flush()
  return () => {
    if (!gl || !fence || gl.isContextLost()) return true
    if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) return false
    gl.deleteSync(fence)
    fence = null
    return true
  }
}

/** Marks all that `promise` waits for. */
export function markPromise(promise: Promise<unknown>): () => boolean {
  let finished = false
  promise.finally(() => (finished = true))
  return () => finished
}
