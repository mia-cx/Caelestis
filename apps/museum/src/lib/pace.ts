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

/** The longest a frame may take without a rest after it, in milliseconds. */
const SMOOTH_MS = 1000 / 60
/** The longest rest, in milliseconds: one a visitor doesn't read as a hang. The player keeps its
 * frames short, so a longer one was mostly waiting for other programs, which had their turn. */
const MOST_REST_MS = 150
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
  /** Hears whether frames have come to take longer than a 60 Hz screen shows them. */
  slow?: (slow: boolean) => void
}

/** A frame drawn. */
type Frame = {
  marks: (() => boolean)[]
  began: number
  /** How long its script ran, in milliseconds. */
  script: number
  /** How long it took until it was finished, in milliseconds, once that is known. */
  took?: number
  /** When that was, if it was watched for. */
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
  /** The last one known to be. */
  let before: Frame | undefined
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
    const drawn = unfinished.length
    for (let frame = unfinished[0]; frame; frame = unfinished[0]) {
      ask(frame, before)
      if (frame.took === undefined) break
      before = unfinished.shift()
      const wasSlow = usual > SMOOTH_MS
      usual = Math.min(frame.took, last)
      const slow = usual > SMOOTH_MS
      if (slow !== wasSlow) for (const drawing of drawings) drawing.slow?.(slow)
      last = frame.took
    }
    return unfinished.length < drawn
  }

  const run = async (now: number) => {
    const settled = settle()
    const rest = settled ? Math.min(usual, 2 * (usual - SMOOTH_MS), MOST_REST_MS) : 0
    const most = usual > SMOOTH_MS ? 0 : 1
    if (rest > 0 || unfinished.length > most) {
      if (rest > 0) await after(rest)
      while (unfinished.length > most && unfinished[0]?.took === undefined) await after(0)
      // Drawn outside a refresh, a frame could be drawn over before it was ever shown.
      return next()
    }
    const began = performance.now()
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
      const frame: Frame = { marks, began, script: performance.now() - began }
      unfinished.push(frame)
      // Where refreshes come further apart, the next one is too late to tell a slow frame.
      after(SMOOTH_MS - frame.script).then(() => ask(frame, before))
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

/** Notes whether `frame` is finished, or else when it does, between the page's other work. Its
 * time starts once `before`, the frame it may have queued behind, was finished. */
async function ask(frame: Frame, before?: Frame) {
  if (frame.late || frame.took !== undefined) return
  if (isFinished(frame)) {
    // Finished when first asked, only its script can have been slow.
    frame.took = frame.script
    return
  }
  frame.late = true
  do await after(0)
  while (!isFinished(frame) && performance.now() - frame.began < MOST_WAIT_MS)
  frame.end = performance.now()
  frame.took = frame.end - Math.max(frame.began, before?.end ?? 0)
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
