/** Asking for what the moment on screen shows, while that moment moves. */

/** What to show: an answer, undefined when nothing was recorded; nothing yet; or a failure. */
export type Shown<A> =
  { state: 'ready'; answer: A | undefined } | { state: 'loading' } | { state: 'failed' }

/** At least this long between two questions, so scrubbing and playing don't ask every frame. */
const EVERY_MS = 150
/** An answer stays this long while the next one loads: long enough that quick ones swap without a
 * blank, short enough that a slow one never leaves the last standing in for it. */
const KEEP_MS = 500
/** After a failure, how long before a moving timeline asks again. */
const AFTER_FAILURE_MS = 2_000

/**
 * Follows one subject through time: call `want` with every change of the subject or the moment.
 * It has one question under way at a time and always ends on the latest one wanted. An answer to
 * another subject is never shown, and one recorded after the moment on screen goes at once.
 */
export function createFollower<A>(
  show: (shown: Shown<A>) => void,
  /** The earliest moment an answer is right for: when it was recorded, or, where it doesn't say,
   * the moment `asked` about. */
  recordedAt: (answer: A, asked: number) => number = (_, asked) => asked,
) {
  type Question = {
    subject: string
    t: number
    ask: (t: number, signal: AbortSignal) => Promise<A | undefined>
  }
  let wanted: Question | undefined
  let settled: Question | undefined
  let asking: AbortController | undefined
  let shown: Shown<A> = { state: 'loading' }
  /** The earliest moment the answer on screen is right for. */
  let since = Number.NEGATIVE_INFINITY
  let earliest = 0
  let next: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined

  const set = (to: Shown<A>) => {
    shown = to
    show(to)
  }

  function want(question: Question) {
    if (wanted?.subject === question.subject && wanted.t === question.t) return
    const same = wanted?.subject === question.subject
    wanted = question
    if (!same) {
      asking?.abort()
      asking = undefined
      settled = undefined
      earliest = Math.min(earliest, performance.now() + EVERY_MS)
      set({ state: 'loading' })
    } else if (shown.state === 'ready') {
      if (question.t >= since) expire()
      else drop()
    }
    schedule()
  }

  /** Lets go of an answer from after the moment on screen. The next question needn't wait: a source
   * that has read the day answers before the next frame. */
  function drop() {
    clearTimeout(expiry)
    expiry = undefined
    clearTimeout(next)
    next = undefined
    earliest = performance.now()
    since = Number.NEGATIVE_INFINITY
    set({ state: 'loading' })
  }

  /** Lets go of the answer on screen unless another confirms or replaces it in time. */
  function expire() {
    expiry ??= setTimeout(() => {
      expiry = undefined
      set({ state: 'loading' })
    }, KEEP_MS)
  }

  function schedule() {
    if (asking || next !== undefined) return
    const wait = earliest - performance.now()
    // At once when it can, so a quick answer is there before the next frame.
    if (wait <= 0) return void run()
    next = setTimeout(() => {
      next = undefined
      run()
    }, wait)
  }

  async function run() {
    const question = wanted
    if (!question || question === settled) return
    const controller = new AbortController()
    asking = controller
    earliest = performance.now() + EVERY_MS
    let result: Shown<A>
    try {
      result = { state: 'ready', answer: await question.ask(question.t, controller.signal) }
    } catch (error) {
      if (!controller.signal.aborted) console.error(error)
      result = { state: 'failed' }
      if (asking === controller) earliest = performance.now() + AFTER_FAILURE_MS
    }
    // The subject changed, or nobody watches any more.
    if (asking !== controller) return
    asking = undefined
    settled = question
    const now = wanted?.t ?? question.t
    const answer = result.state === 'ready' ? result.answer : undefined
    const from = answer === undefined ? Number.NEGATIVE_INFINITY : recordedAt(answer, question.t)
    // When the moment moved back meanwhile, what was recorded after it isn't its answer.
    if (from > now) drop()
    else {
      clearTimeout(expiry)
      expiry = undefined
      since = from
      set(result)
      if (now !== question.t && result.state === 'ready') expire()
    }
    if (wanted !== question) schedule()
  }

  return {
    want,
    /** Asks again after a failure. */
    retry() {
      settled = undefined
      clearTimeout(next)
      next = undefined
      earliest = 0
      set({ state: 'loading' })
      schedule()
    },
    stop() {
      asking?.abort()
      asking = undefined
      wanted = undefined
      clearTimeout(next)
      clearTimeout(expiry)
    },
  }
}
