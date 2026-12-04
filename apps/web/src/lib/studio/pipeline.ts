import type { DitheretteTemplateRecipe } from '@caelestis/shared'
import { type DitheretteArtwork, processDitherette, processors } from '@caelestis/ui/ditherette'
import type { Rgba8Image } from 'ditherette'
// Ditherette's package exports only its JavaScript, so its binaries load by path, as the
// userscript's build reads them (apps/userscript/ditherette-plugin.mjs).
import gpuWasmUrl from '../../../node_modules/ditherette/dist/wasm/gpu/ditherette_wasm_bg.wasm?url'
import wasmUrl from '../../../node_modules/ditherette/dist/wasm/scalar/ditherette_wasm_bg.wasm?url'

/**
 * The template studio's processing on the homepage: the userscript's own Ditherette run
 * (`@caelestis/ui/ditherette`), on its GPU engine where the browser has WebGPU and on the CPU
 * otherwise, in the page rather than a worker. The demo's image is small enough that a CPU run
 * takes a moment, not a stall.
 */

const compile = async (url: string): Promise<WebAssembly.Module> =>
  await WebAssembly.compile(await (await fetch(url)).arrayBuffer())

let engines: Promise<ReturnType<typeof processors>> | undefined

/** Ditherette's engines, compiled on first use. Without the GPU binary, runs use the CPU. */
const loadEngines = (): Promise<ReturnType<typeof processors>> => {
  engines ??= Promise.all([
    compile(wasmUrl),
    'gpu' in navigator ? compile(gpuWasmUrl).catch(() => null) : null,
  ]).then(([wasm, gpu]) => processors(wasm, gpu))
  engines.catch(() => {
    engines = undefined
  })
  return engines
}

/** Settles once every run so far has returned: a GPU engine refuses a call while one runs. */
let turns: Promise<unknown> = Promise.resolve()

/**
 * Run `recipe` on `source` once earlier runs return. The artwork names the engine that ran it.
 * `signal` skips a run that has not started and stops a GPU run; a CPU run always finishes.
 */
export const runRecipe = (
  recipe: DitheretteTemplateRecipe,
  source: Rgba8Image,
  signal: AbortSignal,
): Promise<DitheretteArtwork> => {
  const turn = turns.then(async () => {
    signal.throwIfAborted()
    const processor = await (await loadEngines()).forEngine(recipe.engine)
    signal.throwIfAborted()
    return await processDitherette(processor, source, recipe, undefined, signal)
  })
  turns = turn.catch(() => {})
  return turn
}
