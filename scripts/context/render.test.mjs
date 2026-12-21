import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createOutput } from './browser.mjs'
import { markMessage } from './markers.mjs'
import {
  attributeTreatment,
  cssUrls,
  holdsFixedDescendants,
  replaceCssUrls,
  resolvePreferences,
  rewriteStatePseudos,
} from './render.mjs'

test('a render drops handlers and script URLs however they are disguised', () => {
  assert.equal(attributeTreatment('button', 'onclick', 'go()'), 'drop')
  assert.equal(attributeTreatment('svg', 'onLoad', 'go()'), 'drop')
  assert.equal(attributeTreatment('a', 'href', 'javascript:go()'), 'drop')
  assert.equal(attributeTreatment('a', 'href', ' \u0001JaVa\tscript:go()'), 'drop')
  assert.equal(attributeTreatment('set', 'to', 'java\nscript:go()'), 'drop')
})

test('a render keeps what shows without loading anything, markers included', () => {
  const label = markMessage(3, 'Close')
  assert.equal(attributeTreatment('button', 'aria-label', label), 'keep')
  assert.equal(attributeTreatment('use', 'href', '#icon-close'), 'keep')
  assert.equal(attributeTreatment('img', 'src', 'data:image/png;base64,AAAA'), 'keep')
})

test('a render shows what external URLs load and cuts every other tie to the network', () => {
  assert.equal(attributeTreatment('img', 'src', 'https://wplace.live/tile.png'), 'inline')
  assert.equal(attributeTreatment('img', 'src', 'blob:https://wplace.live/1d2c'), 'inline')
  assert.equal(attributeTreatment('image', 'xlink:href', '/sprite.svg'), 'inline')
  // A link keeps `href`, so link styles hold, but goes nowhere.
  assert.equal(attributeTreatment('a', 'href', 'https://caelest.is/'), 'link')
  assert.equal(attributeTreatment('form', 'action', '/save'), 'drop')
  assert.equal(attributeTreatment('video', 'src', '/intro.mp4'), 'drop')
  assert.equal(attributeTreatment('img', 'srcset', '/a.png 2x'), 'drop')
})

test('a stylesheet loads its fonts and images from data URLs, and nothing it cannot load', () => {
  const css =
    '@font-face { font-family: Pixel; src: url(/fonts/pixel.woff2) format("woff2"); }\n' +
    '.map { background: url(\'https://wplace.live/missing.png\'), url("data:image/png;base64,AA"); }\n' +
    '.filtered { filter: url("#colour-blind"); }'
  assert.deepEqual(cssUrls(css), ['/fonts/pixel.woff2', 'https://wplace.live/missing.png'])
  const inlined = replaceCssUrls(
    css,
    new Map([['/fonts/pixel.woff2', 'data:font/woff2;base64,d09G']]),
  )
  assert.equal(
    inlined,
    '@font-face { font-family: Pixel; src: url("data:font/woff2;base64,d09G") format("woff2"); }\n' +
      '.map { background: url("data:,"), url("data:image/png;base64,AA"); }\n' +
      '.filtered { filter: url("#colour-blind"); }',
  )
})

test('a lifted popover is placed from the ancestor that holds fixed descendants', () => {
  const plain = {
    transform: 'none',
    translate: 'none',
    scale: 'none',
    rotate: 'none',
    perspective: 'none',
    filter: 'none',
    backdropFilter: 'none',
    contain: 'none',
    containerType: 'normal',
    willChange: 'auto',
  }
  assert.equal(holdsFixedDescendants(plain), false)
  // An entrance that ends at `translate: 0` still leaves a containing block behind.
  assert.equal(holdsFixedDescendants({ ...plain, translate: '0px' }), true)
  assert.equal(holdsFixedDescendants({ ...plain, contain: 'content' }), true)
  // A query container, such as the panel, leaves its menus placed from the viewport.
  assert.equal(holdsFixedDescendants({ ...plain, containerType: 'inline-size' }), false)
  assert.equal(holdsFixedDescendants({ ...plain, willChange: 'opacity, transform' }), true)
  assert.equal(holdsFixedDescendants({ ...plain, willChange: 'opacity' }), false)
})

test('state only a script could restore matches what the render records instead', () => {
  assert.equal(
    rewriteStatePseudos(
      '.menu:popover-open, dialog:modal > header, details:open, x-panel:not(:defined), .opener, :host(:defined)',
    ),
    '.menu[data-glossa-open], dialog[data-glossa-open] > header, details[data-glossa-open], ' +
      'x-panel:not(:is(*)), .opener, :host(:is(*))',
  )
})

test("a render keeps the capture's motion and colour settings whatever the viewer's", () => {
  // The capture: reduced motion, light colours.
  const captured = (query) =>
    ['(prefers-reduced-motion:reduce)', '(prefers-reduced-motion)'].includes(
      query.replaceAll(' ', ''),
    )
  assert.equal(
    resolvePreferences(
      '@media (prefers-reduced-motion: no-preference) and (min-width: 40em){a{b:c}}' +
        '@media (prefers-reduced-motion:reduce){d{e:f}}' +
        '@media (prefers-color-scheme: dark){g{h:i}}:root{color-scheme: light dark}',
      captured,
    ),
    '@media (max-width: -1px) and (min-width: 40em){a{b:c}}' +
      '@media (min-width: 0px){d{e:f}}' +
      '@media (max-width: -1px){g{h:i}}:root{color-scheme: light}',
  )
})

test('renders share each asset once, and the next capture clears them', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'caelestis-render-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // A 1×1 PNG's signature and IHDR: all `add` reads of it.
  const png = Buffer.alloc(24)
  png.writeUInt32BE(1, 16)
  png.writeUInt32BE(1, 20)
  const clip = { x: 0, y: 0, width: 1, height: 1 }
  const viewport = { width: 1280, height: 800 }
  const sheet = { path: 'assets/0123456789abcdef.css', text: 'p{color:red}' }

  const output = await createOutput(dir, 'abc', ['panel_close', 'panel_open'])
  await output.add(
    {
      name: 'app/one',
      clip,
      messages: [],
      render: { html: '<p>one</p>', viewport, assets: [sheet] },
    },
    png,
  )
  // A second tab doesn't know what the first delivered, and sends the sheet again.
  await output.add(
    {
      name: 'app/two',
      clip,
      messages: [],
      render: { html: '<p>two</p>', viewport, assets: [sheet] },
    },
    png,
  )
  await output.add({ name: 'app/three', clip, messages: [] }, png)
  await output.finish()

  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.keys, ['panel_close', 'panel_open'])
  assert.deepEqual(manifest.assets, [sheet.path])
  assert.deepEqual(
    manifest.screenshots.map((shot) => shot.render),
    [
      { file: 'renders/app-one.html', viewport, clip },
      { file: 'renders/app-two.html', viewport, clip },
      undefined,
    ],
  )
  assert.equal(await readFile(join(dir, sheet.path), 'utf8'), sheet.text)
  assert.equal(await readFile(join(dir, 'renders/app-two.html'), 'utf8'), '<p>two</p>')

  await createOutput(dir, 'def', [])
  assert.deepEqual((await readdir(dir)).sort(), ['assets', 'manifest.json', 'renders'])
  assert.deepEqual(await readdir(join(dir, 'renders')), [])
  assert.deepEqual(await readdir(join(dir, 'assets')), [])
})
