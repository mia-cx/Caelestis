/**
 * Paces everything the page draws, so a machine too slow for it stays usable: a long frame on
 * a graphics chip holds up every other window until it is done, and frames started one after
 * another leave those windows nothing.
 *
 * It stands in for the page's `requestAnimationFrame`, which the player, the street map and the
 * interface all draw from. Once frames take longer than a 60 Hz screen shows them, none starts
 * before the graphics chip has finished the last one, and each is followed by a rest: as long as
 * the frame itself once they take twice that, up to 150 ms. A machine that keeps up draws as it would without.
 * Playback runs by the clock, so it then shows fewer frames at the same speed.
 */

/** The longest a frame may take without a rest after it, in milliseconds: a 60 Hz screen's
 * refresh, and a little for the clock, as frames that queue at every refresh take just that. */
const SMOOTH_MS = 18
/** The longest rest, in milliseconds: one a visitor doesn't read as a hang. The player keeps its
 * frames short, so a longer one was mostly waiting for other programs, which had their turn. */
const MOST_REST_MS = 150
/** How long to wait to hear that a frame is finished, in milliseconds: a graphics device that
 * was lost may never say. */
const MOST_WAIT_MS = 2000
/** How late a chip that keeps up may say that a frame is finished, in milliseconds: WebGPU
 * takes up to three refreshes of a 120 or 144 Hz screen, for a millisecond or two of work. */
const LATE_MS = 28
/** While frames take little longer than a 60 Hz screen shows them, a few in this many may start
 * before the last is finished. */
const TRY_EVERY = 8
/** How far a time taken here can overshoot, in milliseconds: browsers hold timers back that much. */
const TIMER_MS = 4
/** How many of the last frames say how long a frame takes. */
const RECENT = 4
/** Handles start past any the browser itself gives out. */
const FIRST_HANDLE = 2 ** 30

/** Something that draws in the page's frames. */
export type Drawing = {
  /** Whether it drew since this was last asked. */
  drew: () => boolean
  /** Marks all it has given the graphics chip so far; what it returns tells whether that is
   * finished. */
  mark: () => () => boolean
  /** Hears whether frames have come to take longer than a 60 Hz screen shows them. */
  slow?: (slow: boolean) => void
}

/** A frame drawn. */
type Frame = {
  marks: (() => boolean)[]
  /** When its script was done, and the rest was up to the graphics chip. */
  given: number
  /** When it was last known not to be finished. */
  working: number
  /** When it was finished, once that is known. */
  end?: number
  /** It wasn't finished when first asked, so its end is watched for. */
  late?: boolean
}

type Frames = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>

/** `requestAnimationFrame` and its cancel, running what they are asked for in frames of
 * `native`'s as `drawings` allow. */
export function pacedFrames(native: Frames, drawings: Iterable<Drawing>): Frames {
  const waiting = new Map<number, FrameRequestCallback>()
  let handle = FIRST_HANDLE
  /** A frame is asked for, waits for one before it, or rests. */
  let held = false
  /** The frames drawn that aren't known to be finished, oldest first. */
  const unfinished: Frame[] = []
  /** When the last one known to be was finished. */
  let ended = 0
  /** How many were drawn. */
  let drawn = 0
  /** How long the last finished frames took, in milliseconds, newest first, and what they come to
   * without the slowest: one slow frame among quick ones, as when a page of the map comes in,
   * changes nothing, nor does one quick frame among slow ones. */
  let recent = Array<number>(RECENT).fill(0)
  let usual = 0

  const next = () => {
    held = waiting.size > 0
    if (held) native.requestAnimationFrame(run)
  }

  /** Takes in the frames that have finished. How long the slowest of them took, or 0. */
  const settle = () => {
    let slowest = 0
    for (let frame = unfinished[0]; frame; frame = unfinished[0]) {
      ask(frame)
      if (frame.end === undefined) break
      unfinished.shift()
      // Its time starts once the frame it queued behind was finished, so reports that all come
      // equally late add nothing. Nor does its script: only the chip can hold up other windows.
      const end = Math.max(frame.end, ended)
      const took = end - Math.max(frame.given, ended)
      ended = end
      const wasSlow = usual > SMOOTH_MS
      slowest = Math.max(slowest, took)
      recent = [took, ...recent.slice(0, -1)]
      usual = (recent.reduce((sum, ms) => sum + ms) - Math.max(...recent)) / (RECENT - 1)
      const slow = usual > SMOOTH_MS
      if (slow !== wasSlow) for (const drawing of drawings) drawing.slow?.(slow)
    }
    return slowest
  }

  /** Whether the next frame may start before the last is finished though frames are slow. One at
   * a time, late reports look like slow frames: a few that queue tell them apart. */
  const tries = () => {
    const [last = 0] = recent
    return last <= SMOOTH_MS || (last <= LATE_MS + 2 * TIMER_MS && drawn % TRY_EVERY < RECENT - 1)
  }

  /** Whether another frame may start, by those still unfinished. */
  const mayStart = () => {
    const [oldest] = unfinished
    if (!oldest) return true
    if (usual <= SMOOTH_MS) {
      return unfinished.length === 1 || performance.now() - oldest.given < LATE_MS
    }
    return unfinished.length === 1 && tries()
  }

  const run = async (now: number) => {
    const slowest = settle()
    // The chip has rested since it finished.
    const rested = performance.now() - ended
    const earned = Math.min(slowest, 2 * (slowest - SMOOTH_MS), MOST_REST_MS)
    const queues = unfinished.length > 0 && tries()
    const rest = usual > SMOOTH_MS && !queues ? earned - rested : 0
    // A rest that short isn't worth a refresh.
    const rests = rest > TIMER_MS
    if (rests || !mayStart()) {
      if (rests) await after(rest)
      while (!mayStart() && unfinished[0]?.end === undefined) await after(0)
      // Drawn outside a refresh, a frame could be drawn over before it was ever shown.
      return next()
    }
    // Those asked for by now, but for any another of them cancels first.
    for (const id of [...waiting.keys()]) {
      const callback = waiting.get(id)
      waiting.delete(id)
      try {
        callback?.(now)
      } catch (error) {
        reportError(error)
      }
    }
    const marks: Frame['marks'] = []
    for (const drawing of drawings) {
      try {
        if (drawing.drew()) marks.push(drawing.mark())
      } catch (error) {
        // Whatever broke in one drawing, the rest of the page draws on.
        reportError(error)
      }
    }
    if (marks.length) {
      const given = performance.now()
      const frame: Frame = { marks, given, working: given }
      unfinished.push(frame)
      drawn++
      // Where refreshes come further apart, the next one is too late to tell a slow frame.
      after(SMOOTH_MS).then(() => ask(frame))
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

/** Whether all of `frame` is finished. What can't tell, as after a crash, isn't waited for. */
function isFinished(frame: Frame): boolean {
  try {
    return frame.marks.every((mark) => mark())
  } catch (error) {
    reportError(error)
    return true
  }
}

/** Notes whether `frame` is finished, or else when it does, between the page's other work. */
async function ask(frame: Frame) {
  if (frame.end !== undefined) return
  const now = performance.now()
  if (isFinished(frame) || now - frame.given >= MOST_WAIT_MS) {
    // Not looked at for longer, it finished behind some script, no telling when.
    const seen = frame.late && now - frame.working <= 2 * TIMER_MS
    frame.end = seen ? now : frame.working
    return
  }
  frame.working = now
  if (frame.late) return
  frame.late = true
  do {
    await after(0)
    ask(frame)
  } while (frame.end === undefined)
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
