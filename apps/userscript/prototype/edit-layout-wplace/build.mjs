// PROTOTYPE, throwaway (#1200). Builds caelestis-layout-prototype.user.js, a userscript that runs
// edit layout on wplace.live beside the normal Caelestis.
//   node build.mjs           build once
//   node build.mjs --serve   rebuild on every change and serve it on every interface, port 4720
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { context } from 'esbuild'

const here = new URL('.', import.meta.url)
const FILE = 'caelestis-layout-prototype.user.js'
const PORT = 4720
const HOST = process.env.PROTOTYPE_HOST ?? 'hephaestus.netbird.mia.cx'

// The version is the build time, so a userscript manager sees every rebuild as an update.
const header = `// ==UserScript==
// @name         Caelestis layout prototype
// @namespace    https://github.com/mia-cx/Caelestis/prototype/edit-layout-wplace
// @version      0.1.${Math.floor(Date.now() / 1000)}
// @description  PROTOTYPE (#1200): edit layout on Wplace. Layouts stay in this browser.
// @match        https://wplace.live/*
// @run-at       document-idle
// @noframes
// @grant        none
// @downloadURL  http://${HOST}:${PORT}/${FILE}
// @updateURL    http://${HOST}:${PORT}/${FILE}
// ==/UserScript==
`

const ctx = await context({
  entryPoints: [new URL('main.ts', here).pathname],
  outfile: new URL(FILE, here).pathname,
  bundle: true,
  format: 'iife',
  target: 'es2022',
  banner: { js: header },
  // The icons are a dependency of packages/ui, not of the userscript.
  nodePaths: [new URL('../../../../packages/ui/node_modules', here).pathname],
  logLevel: 'info',
})
if (process.argv.includes('--serve')) {
  // Plain node:http, because esbuild's own server refuses any Host but localhost and its IPs.
  await ctx.watch()
  const file = new URL(FILE, here)
  createServer((request, response) => {
    if (request.url?.split('?')[0] !== `/${FILE}`) return response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
    response.end(readFileSync(file))
  }).listen(PORT, '0.0.0.0')
  console.log(`Install from http://${HOST}:${PORT}/${FILE}`)
} else {
  await ctx.rebuild()
  await ctx.dispose()
}
