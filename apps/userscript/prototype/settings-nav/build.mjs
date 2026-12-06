// PROTOTYPE, throwaway: answers "settings as pages or as accordions?" (#1210, map #1205).
// Builds one self-contained HTML file, settings-nav.html, with the script inlined. Wplace's own
// stylesheets and map tiles come from the cache edit-layout's capture fills, so nothing of Wplace's
// is committed. `--watch` rebuilds on every change.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { context } from 'esbuild'

const here = new URL('.', import.meta.url)
const out = new URL('settings-nav.html', here)
const repo = new URL('../../../../', here)
const cache = join(homedir(), '.cache', 'caelestis-wplace-ui')
mkdirSync(join(cache, 'css'), { recursive: true })
mkdirSync(join(cache, 'tiles'), { recursive: true })

const download = async (url, file, as = 'text') => {
  if (!existsSync(file)) {
    const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } })
    if (!response.ok) throw new Error(`${url}: ${response.status}`)
    writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  }
  return as === 'text' ? readFileSync(file, 'utf8') : readFileSync(file)
}

const page = join(cache, '1-map.json')
if (!existsSync(page)) {
  console.log('No captured Wplace page yet; capturing it signed out.')
  spawnSync('node', [new URL('../edit-layout/capture.mjs', here).pathname, cache], { stdio: 'inherit' })
}
const captured = JSON.parse(readFileSync(page, 'utf8'))
const css = (
  await Promise.all(
    captured.sheets.map(async (url) =>
      (await download(url, join(cache, 'css', url.split('/').pop())))
        // Fonts and images resolve against the sheet they came from, not this page.
        .replace(/url\((['"]?)\.\//g, `url($1${new URL('./', url)}`)
        .replace(/url\((['"]?)\//g, 'url($1https://wplace.live/'),
    ),
  )
).join('\n')

const tiles = {}
const names = [702, 703, 704].flatMap((y) => [1036, 1037, 1038, 1039].map((x) => `${x}/${y}`))
for (const name of names) {
  const file = join(cache, 'tiles', `${name.replace('/', '-')}.png`)
  const png = await download(`https://backend.wplace.live/files/s0/tiles/${name}.png`, file, 'binary')
  tiles[name.replace('/', '-')] = `data:image/png;base64,${png.toString('base64')}`
}

const write = (script) => {
  const html = readFileSync(new URL('index.html', here), 'utf8')
    .replace('/*WPLACE_CSS*/', () => css)
    .replace('/*TILES*/', () => JSON.stringify(tiles))
    .replace('/*SCRIPT*/', () => script)
  writeFileSync(out, html)
  console.log(`wrote ${out.pathname}`)
}

const ctx = await context({
  entryPoints: [new URL('main.ts', here).pathname],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  write: false,
  // The real labels and defaults, straight from source: shared is not built in a fresh checkout.
  alias: { '@caelestis/shared': new URL('packages/shared/src/index.ts', repo).pathname },
  // The icons are a dependency of packages/ui, not of the userscript.
  nodePaths: [new URL('packages/ui/node_modules', repo).pathname],
  plugins: [
    {
      name: 'inline-into-html',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length === 0) write(result.outputFiles[0].text)
        })
      },
    },
  ],
})
if (process.argv.includes('--watch')) await ctx.watch()
else {
  await ctx.rebuild()
  await ctx.dispose()
}
