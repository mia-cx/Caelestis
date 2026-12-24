/**
 * Captures Wplace Museum for translation context: the real player on a stand-in archive
 * (archive.mjs), with its menus, panels and errors open. See scripts/context/capture.mjs.
 *
 * Needs the Wasm player: `pnpm --filter @caelestis/wplace-museum player`.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { withViteApp } from '../../../scripts/context/vite-app.mjs'
import { archivePlugin, PLACE } from './archive.mjs'

/** How long the player may take to start or load a view, in milliseconds. */
const LOAD_TIMEOUT = 20_000

/** The street map's style: bare land, since its tiles come from a live service. */
const STREET_STYLE = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } }],
}

/** Renders the museum's pages, and what a visitor can open on them, into `output`. */
export const captureMuseum = async (context) => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  if (!existsSync(`${root}static/player`))
    throw new Error('Build the player first: pnpm --filter @caelestis/wplace-museum player')
  await withViteApp({ ...context, root, createServer, plugins: [archivePlugin()] }, surfaces)
}

const surfaces = async ({ tab, origin }) => {
  /** Part of a URL whose requests fail, or wait until `release`, while set. */
  let failing
  let holding
  const held = []
  tab.on('Fetch.requestPaused', ({ requestId, request: { url } }) => {
    const settle = () =>
      url.startsWith(origin) && !(failing && url.includes(failing))
        ? tab.call('Fetch.continueRequest', { requestId })
        : url.startsWith('https://tiles.openfreemap.org/styles/')
          ? tab.call('Fetch.fulfillRequest', {
              requestId,
              responseCode: 200,
              responseHeaders: [{ name: 'access-control-allow-origin', value: '*' }],
              body: Buffer.from(JSON.stringify(STREET_STYLE)).toString('base64'),
            })
          : tab.call('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' })
    if (holding && url.includes(holding)) held.push(settle)
    // A request whose page has gone can't be answered.
    else settle().catch(() => {})
  })
  await tab.call('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] })
  // A WebGL canvas empties once shown, and the render reads the player's and the street map's after.
  await tab.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `const { getContext } = HTMLCanvasElement.prototype
      HTMLCanvasElement.prototype.getContext = function (type, options) {
        const kept = type === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options
        return getContext.call(this, type, kept)
      }`,
  })
  /** Lets the held requests through, and holds `next`, if any, from now on. */
  const release = async (next) => {
    holding = next
    await Promise.all(held.splice(0).map((settle) => settle()))
  }

  /** Runs `script` in the page with `args`. */
  const run = (script, ...args) =>
    tab.evaluate(`(${script})(...${JSON.stringify(args)})`, LOAD_TIMEOUT)
  /** Waits until `condition` holds in the page. */
  const until = async (condition, ...args) => {
    const deadline = Date.now() + LOAD_TIMEOUT
    while (!(await run(condition, ...args))) {
      if (Date.now() > deadline) {
        const shown = await run(() => document.body.innerText)
        throw new Error(`Never: ${condition} ${args}\nThe page shows: ${shown}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  const shows = (key) => until((key) => caelestisContext.findAll(key).length > 0, key)
  /** Waits until the player shows its view and has loaded it. */
  const loaded = async () => {
    await until(
      () => document.querySelector('.loading') && !document.querySelector('.throbber svg'),
    )
    // The throbber waits a moment before it shows, so a load may only just have begun.
    await new Promise((resolve) => setTimeout(resolve, 500))
    await until(() => !document.querySelector('.throbber svg'))
  }
  const snap = (name) => run((name) => caelestisContext.snap(name), `museum/${name}`)
  const click = async (key) => {
    await shows(key)
    await run((key) => {
      const [found] = caelestisContext.findAll(key)
      return caelestisContext.click(found.closest('button, a, label') ?? found)
    }, key)
  }
  const press = (key) => run((key) => caelestisContext.press(key), key)
  /** Keeps passing notices, such as "Link copied", on screen; the next page clears it. */
  const holdNotices = () =>
    run(() => {
      const wait = window.setTimeout
      window.setTimeout = (callback, ms, ...args) =>
        ms === 900 || ms === 1500 ? 0 : wait(callback, ms, ...args)
    })
  const search = async (query, key) => {
    await run((query) => {
      const field = document.querySelector('[type=search]')
      field.focus()
      field.value = query
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }, query)
    await shows(key)
  }
  const clipboard = (setting) =>
    tab.call(
      'Browser.setPermission',
      { permission: { name: 'clipboard-write' }, setting, origin },
      null,
    )

  const at = ({ zoom = 13, ...rest } = {}) => new URLSearchParams({ ...PLACE, zoom, ...rest })
  const visit = async (path) => {
    await tab.navigate(`${origin}${path}`)
    await tab.ready()
  }
  const open = async (link) => {
    await visit(`/?${at(link)}`)
    await loaded()
  }

  await visit('/about')
  // The entrance and its name follow the window, which grows to the page's height for the shot.
  await run(() => {
    const [entrance, name] = [document.querySelector('header'), document.querySelector('h1')]
    entrance.style.height = getComputedStyle(entrance).height
    const { width, margin } = getComputedStyle(name)
    Object.assign(name.style, { width, margin })
  })
  await tab.snapPage('museum/about')

  holding = 'wpa_player_bg.wasm'
  await visit(`/?${at()}`)
  await snap('museum_loading_player')
  await release('/cdn/pages/')
  await until(() => document.querySelector('.loading .throbber svg'))
  await snap('museum_loading_map')
  await release()
  await loaded()
  await snap('home')

  await click('archive_layers')
  await snap('archive_layers')
  failing = '/regions.json'
  await click('layers_regions')
  await shows('regions_failed')
  await snap('archive_layers/regions_failed')
  failing = undefined
  await click('layers_regions')
  await click('layers_regions')
  await click('export_street_map')
  await click('museum_tile_grid')
  await loaded()
  await snap('archive_layers/layers_regions')

  await open()
  await click('mode_label')
  await snap('mode_label')
  await click('mode_activity')
  await loaded()
  await snap('mode_label/mode_activity')
  await click('mode_contested')
  await loaded()
  await snap('mode_label/mode_contested')
  await click('mode_timelapse')
  await press('Escape')

  await run(() => caelestisContext.click(document.querySelector('canvas'), 'right'))
  await snap('museum_this_place')
  await clipboard('granted')
  await holdNotices()
  await click('museum_copy_coordinates')
  await shows('museum_coordinates_copied')
  await snap('museum_this_place/museum_copy_coordinates')
  await press('Escape')

  failing = '/cdn/places/'
  await search('san', 'place_search_failed')
  await snap('place_search/place_search_failed')
  failing = undefined
  await search('san ', 'place_country')
  await snap('place_search')
  await search('35.6762, 139.6503', 'place_go_to')
  await snap('place_search/place_go_to')
  await search('zzz', 'place_none')
  await snap('place_search/place_none')
  // Closes the results, then clears the field.
  await press('Escape')
  await press('Escape')

  await click('museum_compare_two')
  await loaded()
  await snap('museum_compare_two')
  await click('museum_compare_two')
  await click('museum_hide_controls')
  await snap('museum_hide_controls')
  await click('museum_hide_controls')

  const panel = 'archive_share_or_download'
  await click(panel)
  await snap(panel)
  await click('archive_timelapse')
  await snap(`${panel}/archive_timelapse`)
  await click('export_speed')
  await snap(`${panel}/export_speed`)
  await click('export_copy_link')
  await shows('export_link_copied')
  await snap(`${panel}/export_copy_link`)
  await click('export_copy_iframe')
  await shows('export_iframe_copied')
  await snap(`${panel}/export_copy_iframe`)
  await clipboard('denied')
  await click('export_copy_link')
  await shows('export_copy_failed')
  await snap(`${panel}/export_copy_failed`)
  await click('archive_download')
  for (const section of ['export_size', 'export_encoding', 'export_overlays']) await click(section)
  await snap(`${panel}/archive_download/archive_timelapse`)
  // Hundreds of thousands of frames, so it's still running when cancelled.
  await click('export_download')
  await shows('export_frame_of')
  await snap(`${panel}/archive_download/archive_timelapse/export_download`)
  await click('common_cancel')
  await click('export_image')
  await snap(`${panel}/archive_download`)

  // Zoomed in this far, half the window is some twenty pixels wide.
  await open({ zoom: 17 })
  await click(panel)
  await click('archive_download')
  await snap(`${panel}/export_street_too_small`)

  // A moment only the older archive has.
  await open({ t: '2026-04-01T20:00Z' })
  await snap('layers_history')

  const embed = `/embed?${at({ t: '2026-12-11T00:00Z', end: '2026-12-20T00:00Z' })}`
  await visit(embed)
  await loaded()
  await snap('embed')
  await click('embed_play')
  await shows('embed_pause')
  await snap('embed/embed_play')

  failing = 'wpa_player_bg.wasm'
  await visit(embed)
  await shows('player_start_failed')
  await snap('embed/player_start_failed')
  failing = undefined
  // A browser with hardware acceleration turned off.
  await tab.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `HTMLCanvasElement.prototype.getContext = () => null
      Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined })`,
  })
  await visit(embed)
  await shows('player_needs_graphics')
  await snap('embed/player_needs_graphics')
}
