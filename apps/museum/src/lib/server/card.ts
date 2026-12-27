/**
 * Draws a link preview's card in the Worker with wpa-card (tools/wplace-archive/crates/card),
 * built to `card/card.wasm` by `pnpm card`. Each card gets a fresh instance, so a failed one
 * leaves nothing behind and memory goes back after every card.
 *
 * An isolate draws one card at a time. A busy replay can use over 100 MiB of wasm memory,
 * and every request an isolate serves shares its 128 MiB.
 */

import { delay, packRange, type Timelapse } from './archive.ts'
import wasm from './card/card.wasm'
import type { CardView } from './preview.ts'
import { drawStreet } from './street.ts'

/** wpa-card's exports (its `wasm` module). */
type Exports = {
  memory: WebAssembly.Memory
  alloc(length: number): number
  free(at: number, length: number): void
  output_ptr(): number
  output_len(): number
  card_new(
    older: number,
    olderLength: number,
    manifest: number,
    manifestLength: number,
    hasPlace: number,
    lat: number,
    lng: number,
    zoom: number,
    t: number,
    start: number,
    end: number,
    speed: number,
    day: number,
    flash: number,
  ): number
  card_wants(card: number): number
  card_feed(
    card: number,
    source: number,
    pack: number,
    offset: number,
    data: number,
    length: number,
  ): number
  card_map(card: number): void
  card_tile(card: number, data: number, length: number, x: number, y: number, side: number): number
  card_render(card: number, street: boolean): number
}

const OK = 0
/** `card_render`: the card changed, and wants more pages before the next try. */
const AGAIN = 1
/** The longest a card may take to fetch what it wants next. */
const FETCH_TIMEOUT_MS = 20_000
/** How long a card may hold the isolate's one drawing slot, since it took it or last renewed it,
 * before the next takes it over: past the longest a card fetches at a time, so only one whose
 * fetches were cancelled under it, and never settle, is passed. */
const HOLD_MS = FETCH_TIMEOUT_MS + 5_000

/** The card the isolate is drawing: since when it holds the slot, and its end, settled either
 * way. */
let slot: { since: number; done: Promise<unknown> } | undefined

/** Runs `job` once no other job holds the slot, or once the one holding it has held it for
 * `HOLD_MS`. A job that gets somewhere calls `renew` to hold it as long again. Each waiter
 * rechecks who holds the slot when it wakes, so as one job ends, only the first waiter takes
 * it. */
export async function oneAtATime<T>(job: (renew: () => void) => Promise<T>): Promise<T> {
  for (let held = slot; held; held = slot) {
    const left = held.since + HOLD_MS - Date.now()
    if (left <= 0) break
    await Promise.race([held.done, delay(left)])
  }
  const mine: NonNullable<typeof slot> = { since: Date.now(), done: Promise.resolve() }
  const result = job(() => {
    mine.since = Date.now()
  })
  mine.done = result.catch(() => {})
  slot = mine
  mine.done.then(() => {
    if (slot === mine) slot = undefined
  })
  return result
}

/** `view`'s card, as a WebP file, from `chain`: the live archive, after its older history when
 * the view needs it. A temporary map outage gets an uncached artwork-only response. */
export function renderCard(chain: [Timelapse] | [Timelapse, Timelapse], view: CardView) {
  return oneAtATime((renew) => draw(chain, view, renew))
}

async function draw(
  chain: [Timelapse] | [Timelapse, Timelapse],
  view: CardView,
  renew: () => void,
) {
  const failed = new AbortController()
  const fetching = () => AbortSignal.any([failed.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)])
  const card = new WebAssembly.Instance(wasm, {}).exports as unknown as Exports
  const output = () => new Uint8Array(card.memory.buffer, card.output_ptr(), card.output_len())
  const failure = () => new Error(new TextDecoder().decode(output()))
  /** Calls `f` with each of `inputs` copied in as a pointer and a length, and frees them
   * after. A panic traps, leaving its message as the output. */
  const withInputs = (inputs: Uint8Array[], f: (...args: number[]) => number): number => {
    const args = inputs.flatMap((bytes) => {
      const at = card.alloc(bytes.length)
      new Uint8Array(card.memory.buffer, at, bytes.length).set(bytes)
      return [at, bytes.length]
    })
    let result: number
    try {
      result = f(...args)
    } catch (error) {
      throw error instanceof WebAssembly.RuntimeError ? failure() : error
    }
    for (let i = 0; i < args.length; i += 2) card.free(args[i], args[i + 1])
    return result
  }
  const { place } = view
  const span = 'span' in view ? view.span : undefined
  // Without the older history, an empty manifest stands for it.
  const older = chain.length === 2 ? chain[0].bytes : new Uint8Array()
  const handle = withInputs([older, chain[chain.length - 1].bytes], (...manifests) =>
    card.card_new(
      ...(manifests as [number, number, number, number]),
      place ? 1 : 0,
      place?.lat ?? 0,
      place?.lng ?? 0,
      place?.zoom ?? 0,
      't' in view ? view.t : -1,
      span?.start ?? 0,
      span?.end ?? 0,
      span?.speed ?? 0,
      view.theme === 'day' ? 1 : 0,
      span && view.flash ? 1 : 0,
    ),
  )
  if (handle === 0) throw failure()
  // Use the renderer's actual viewport, including its pole and zoom clamps. Fetch the
  // map alongside the archive, and draw it once for the entire replay.
  async function map() {
    if (view.street === false) return false
    card.card_map(handle)
    const [left, top, world] = new Float64Array(output().slice().buffer)
    const signal = fetching()
    await drawStreet(left, top, world, signal, (bytes, x, y, side) => {
      const fed = withInputs([bytes], (data, length) =>
        card.card_tile(handle, data, length, x, y, side),
      )
      if (fed !== OK) throw failure()
    })
    return true
  }
  const mapped = map().catch((error) => {
    if (!failed.signal.aborted) console.error('Street map unavailable for preview', error)
    return false
  })
  /** Fetches what the card wants, round after round, until it can be drawn. */
  async function feed() {
    for (;;) {
      if (withInputs([], () => card.card_wants(handle)) !== OK) throw failure()
      // Each wanted range as its timelapse's place in the chain, pack, offset and length.
      const numbers = new Float64Array(output().slice().buffer)
      if (numbers.length === 0) return
      const signal = fetching()
      const ranges = []
      for (let i = 0; i < numbers.length; i += 4) ranges.push(numbers.slice(i, i + 4))
      // Let each response go as soon as wasm has its bytes. A full HD view can
      // otherwise keep tens of megabytes of duplicate segment data until rendering.
      // Cancel siblings on the first failure and drain them before releasing the
      // drawing slot. A response already in flight must never feed a failed card.
      await Promise.allSettled(
        ranges.map(async ([source, pack, offset, length]) => {
          try {
            const bytes = await packRange(chain[source].base, pack, offset, length, signal)
            if (signal.aborted) return
            const fed = withInputs([bytes], (data, length) =>
              card.card_feed(handle, source, pack, offset, data, length),
            )
            if (fed !== OK) throw failure()
          } catch (error) {
            failed.abort(error)
          }
        }),
      )
      signal.throwIfAborted()
      renew()
    }
  }
  try {
    for (;;) {
      await feed()
      const street = await mapped
      const drawn = withInputs([], () => card.card_render(handle, street))
      if (drawn === OK) {
        return { image: output().slice(), cacheable: street || view.street === false }
      }
      if (drawn !== AGAIN) throw failure()
      renew()
    }
  } catch (error) {
    failed.abort(error)
    await mapped
    throw error
  }
}
