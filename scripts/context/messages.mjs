/**
 * The capture build's stand-in for `@caelestis/i18n/messages`: every message, wrapped so its output
 * carries invisible markers naming its key (see markers.mjs). Bundlers get it from the plugins here;
 * nothing writes it to disk, and production builds never resolve it.
 */
import { fileURLToPath } from 'node:url'

const COMPILED = new URL('../../packages/i18n/dist/messages/_index.js', import.meta.url)
const SPECIFIER = '@caelestis/i18n/messages'
const VIRTUAL = '\0caelestis-context-messages'

/** Every compiled message key, in the order markers number them. Build `@caelestis/i18n` first. */
export const messageKeys = async () => Object.keys(await import(COMPILED.href))

/** The source of the wrapped message module. */
export const captureMessagesSource = async () => {
  const keys = await messageKeys()
  const path = (file) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)))
  return [
    `import * as compiled from ${JSON.stringify(fileURLToPath(COMPILED))}`,
    `import { markMessage } from ${path('./markers.mjs')}`,
    `import { installContextCapture } from ${path('./page.mjs')}`,
    `const keys = ${JSON.stringify(keys)}`,
    'installContextCapture(keys)',
    'const wrap = (index) => (...args) => markMessage(index, compiled[keys[index]](...args))',
    ...keys.map((key, index) => `export const ${key} = wrap(${index})`),
  ].join('\n')
}

/** An esbuild plugin that resolves `@caelestis/i18n/messages` to the wrapped messages. */
export const contextEsbuildPlugin = (source) => ({
  name: 'caelestis-context-messages',
  setup(build) {
    build.onResolve({ filter: /^@caelestis\/i18n\/messages$/ }, () => ({
      path: SPECIFIER,
      namespace: 'caelestis-context',
    }))
    build.onLoad({ filter: /.*/, namespace: 'caelestis-context' }, () => ({
      contents: source,
      loader: 'js',
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    }))
  },
})

/** A Vite plugin that resolves `@caelestis/i18n/messages` to the wrapped messages. */
export const contextVitePlugin = (source) => ({
  name: 'caelestis-context-messages',
  enforce: 'pre',
  resolveId: (id) => (id === SPECIFIER ? VIRTUAL : undefined),
  load: (id) => (id === VIRTUAL ? source : undefined),
})
