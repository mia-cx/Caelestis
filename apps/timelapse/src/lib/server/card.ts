/**
 * Draws a link preview's card in the Worker with wpa-card (tools/wplace-archive/crates/card),
 * built to `card/card.wasm` by `pnpm card`. Each card gets a fresh instance, so a failed one
 * leaves nothing behind and memory goes back after every card.
 */

import { packRange, type Timelapse } from './archive.ts'
import wasm from './card/card.wasm'
import type { Band, CardView } from './preview.ts'

/** wpa-card's exports (its `wasm` module). */
type Exports = {
  memory: WebAssembly.Memory
  alloc(length: number): number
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
  card_render(
    card: number,
    title: number,
    titleLength: number,
    line: number,
    lineLength: number,
  ): number
}

const OK = 0

/** `view`'s card under `band`, as a WebP file, from `chain`: the live archive, after its older
 * history when the view needs it. */
export async function renderCard(
  chain: [Timelapse] | [Timelapse, Timelapse],
  view: CardView,
  band: Band,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const card = new WebAssembly.Instance(wasm, {}).exports as unknown as Exports
  const output = () => new Uint8Array(card.memory.buffer, card.output_ptr(), card.output_len())
  const failure = () => new Error(new TextDecoder().decode(output()))
  const copyIn = (bytes: Uint8Array): [number, number] => {
    const at = card.alloc(bytes.length)
    new Uint8Array(card.memory.buffer, at, bytes.length).set(bytes)
    return [at, bytes.length]
  }
  // A panic traps, leaving its message as the output.
  const call = <T>(f: () => T): T => {
    try {
      return f()
    } catch (error) {
      throw error instanceof WebAssembly.RuntimeError ? failure() : error
    }
  }
  const { place } = view
  const span = 'span' in view ? view.span : undefined
  const handle = call(() =>
    card.card_new(
      ...(chain.length === 2 ? copyIn(chain[0].bytes) : ([0, 0] as [number, number])),
      ...copyIn(chain[chain.length - 1].bytes),
      place ? 1 : 0,
      place?.lat ?? 0,
      place?.lng ?? 0,
      place?.zoom ?? 0,
      't' in view ? view.t : -1,
      span?.start ?? 0,
      span?.end ?? 0,
      span?.speed ?? 0,
    ),
  )
  if (handle === 0) throw failure()
  for (;;) {
    if (call(() => card.card_wants(handle)) !== OK) throw failure()
    // Each wanted range as its timelapse's place in the chain, pack, offset and length.
    const numbers = new Float64Array(output().slice().buffer)
    if (numbers.length === 0) break
    const ranges = []
    for (let i = 0; i < numbers.length; i += 4) ranges.push(numbers.slice(i, i + 4))
    const fetched = await Promise.all(
      ranges.map(async ([source, pack, offset, length]) => ({
        source,
        pack,
        offset,
        bytes: await packRange(chain[source].base, pack, offset, length, signal),
      })),
    )
    for (const { source, pack, offset, bytes } of fetched) {
      if (call(() => card.card_feed(handle, source, pack, offset, ...copyIn(bytes))) !== OK)
        throw failure()
    }
  }
  const text = new TextEncoder()
  const rendered = call(() =>
    card.card_render(handle, ...copyIn(text.encode(band.title)), ...copyIn(text.encode(band.line))),
  )
  if (rendered !== OK) throw failure()
  return output().slice()
}
