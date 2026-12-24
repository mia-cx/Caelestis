import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = fileURLToPath(new URL('.', import.meta.url))
const entry = import.meta.resolve('ditherette')
const variants = ['scalar', 'gpu']

const wasmPath = (variant) =>
  fileURLToPath(new URL(`./wasm/${variant}/ditherette_wasm_bg.wasm`, entry))

/**
 * Ditherette's binaries from the installed package: each one's `path` on disk, which the extension
 * ships, and its `url` on jsDelivr for the userscript's `@resource`, pinned to its version and hash
 * so the lockfile decides what users download.
 * `src/templates/ditherette-resources.ts` reads them back by name.
 */
export const ditheretteResources = () => {
  const packageJson = new URL('../package.json', entry)
  const { version } = JSON.parse(readFileSync(packageJson, 'utf8'))
  const root = fileURLToPath(new URL('.', packageJson))
  return variants.map((variant) => {
    const path = wasmPath(variant)
    const sha256 = createHash('sha256').update(readFileSync(path)).digest('base64')
    const file = relative(root, path).split('\\').join('/')
    return {
      variant,
      path,
      name: `ditherette-${variant}`,
      sha256,
      url: `https://cdn.jsdelivr.net/npm/ditherette@${version}/${file}#sha256=${sha256}`,
    }
  })
}

/** Inline Ditherette's scalar and GPU binaries as `ditherette:scalar-wasm` and `ditherette:gpu-wasm`. */
const ditheretteAssets = (plugin) => {
  plugin.onResolve({ filter: /^ditherette:(scalar|gpu)-wasm$/ }, (args) => ({
    path: args.path,
    namespace: 'ditherette',
  }))
  plugin.onLoad({ filter: /^ditherette:(scalar|gpu)-wasm$/, namespace: 'ditherette' }, (args) => {
    const path = wasmPath(args.path === 'ditherette:gpu-wasm' ? 'gpu' : 'scalar')
    return { contents: readFileSync(path), loader: 'binary', watchFiles: [path] }
  })
}

/**
 * Ditherette ships its WebAssembly beside its JavaScript and finds it through `import.meta.url`,
 * which a single-file userscript does not have. This plugin provides `ditherette:wasm`, which loads
 * a binary by variant, and a separately bundled worker as `ditherette:worker`; the userscript hands
 * the binaries to Ditherette itself.
 *
 * `wasm: 'inline'` bundles the binaries, for development builds that run without a manager.
 * `wasm: 'resource'` loads them by name when they are first needed: from the userscript's
 * `@resource`s, or from the files the extension ships (see `ditheretteResources`). Inlined, they add
 * 2.9 MB to a script that every page load parses and that addons.mozilla.org caps at 5 MB.
 */
export const ditherettePlugin = ({ minify, wasm = 'inline' }) => ({
  name: 'ditherette',
  setup(plugin) {
    ditheretteAssets(plugin)
    plugin.onResolve({ filter: /^ditherette:wasm$/ }, (args) => ({
      path: args.path,
      namespace: 'ditherette',
    }))
    plugin.onLoad({ filter: /^ditherette:wasm$/, namespace: 'ditherette' }, () => {
      if (wasm === 'inline')
        return {
          contents: `import scalar from 'ditherette:scalar-wasm'
import gpu from 'ditherette:gpu-wasm'
export default async (variant) => (variant === 'gpu' ? gpu : scalar)`,
          loader: 'js',
        }
      // The managers that ignore the URL's hash still get their bytes checked against it.
      const pins = Object.fromEntries(
        ditheretteResources().map(({ variant, name, sha256 }) => [variant, { name, sha256 }]),
      )
      return {
        contents: `import load from ${JSON.stringify(resolve(here, 'src/templates/ditherette-resources.ts'))}
const pins = ${JSON.stringify(pins)}
export default (variant) => load(pins[variant].name, pins[variant].sha256)`,
        loader: 'js',
        resolveDir: here,
      }
    })
    plugin.onResolve({ filter: /^ditherette:worker$/ }, (args) => ({
      path: args.path,
      namespace: 'ditherette',
    }))
    plugin.onLoad({ filter: /^ditherette:worker$/, namespace: 'ditherette' }, async () => {
      const worker = await build({
        entryPoints: [resolve(here, 'src/templates/ditherette-worker.ts')],
        absWorkingDir: here,
        bundle: true,
        write: false,
        format: 'iife',
        target: 'es2022',
        minify,
        metafile: true,
        logLevel: 'warning',
        plugins: [{ name: 'ditherette-assets', setup: ditheretteAssets }],
      })
      return {
        contents: `export default ${JSON.stringify(worker.outputFiles[0].text)}`,
        loader: 'js',
        watchFiles: Object.keys(worker.metafile.inputs).map((input) => resolve(here, input)),
      }
    })
  },
})
