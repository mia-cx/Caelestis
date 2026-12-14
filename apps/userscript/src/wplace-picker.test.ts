import {
  decodePng,
  encodeIndexedPngNow,
  type SimulatedInputSwitches,
  TILE_SIZE,
  TRANSPARENT_INDEX,
  WORLD_TEMPLATE_SURFACE,
  WPLACE_PALETTE,
} from '@caelestis/shared'
import { expect, it, vi } from 'vitest'
import type { ActiveAllianceSurface } from './alliance-surface.js'
import type { NativePixelSnapshot } from './native-pixels.js'
import { installPageRequestObserver } from './page-requests.js'
import { overlayIndexAt } from './paint-cell.js'
import { setState } from './settings.js'
import { installHeldKeyTracker, isForwardedEvent } from './simulated-input.js'
import { addLocalTemplate, removeLocalTemplate } from './templates/template-edits.js'
import { observeTileResponses } from './tile-attribution.js'
import { isPaintOpen, watchPaintSelection } from './wplace-paint.js'
import { installPickTileRoute } from './wplace-pick-tile.js'
import { startColourPicker } from './wplace-picker.js'
import { setWplacePatchEnabled } from './wplace-switches.js'

// Each test sets the alliance editor it shows and the native art Wplace has drawn in it.
const page = vi.hoisted(() => ({
  alliance: null as ActiveAllianceSurface | null,
  artboard: { committed: [], draft: [] } as NativePixelSnapshot,
  mapShows: true,
}))

// Wplace owns projection and native tile reads. Keep our template lookup and swatch selection real.
// Each 20 screen pixels to the right is the next canvas column.
vi.mock('./map-view.js', () => ({
  canvasPixelAt: (clientX: number) => ({ x: 100 + Math.floor(clientX / 20), y: 200 }),
}))
vi.mock('./map-handle.js', () => ({ getMap: () => null }))
vi.mock('./alliance-editor-dom.js', () => ({
  activeAllianceEditorStage: () => page.alliance?.stage ?? null,
  activeAllianceDialog: () => page.alliance?.stage?.closest('dialog[open]') ?? null,
}))
vi.mock('./alliance-surface.js', () => ({
  activeAllianceSurface: () => page.alliance,
}))
vi.mock('./gl/artboard-pixels.js', () => ({ readArtboardPixels: () => page.artboard }))
vi.mock('./tile-pixels.js', () => ({ ensureTilePixels: () => false }))
vi.mock('./world-native-pixels.js', () => ({
  worldNativePixels: () => ({ committed: [], draft: [] }),
}))
vi.mock('./templates/move.js', () => ({ isMoving: () => false }))
vi.mock('./wplace-tile-refresh.js', () => ({ mapShowsTile: () => page.mapShows }))

const colour = (name: string) => {
  const entry = WPLACE_PALETTE.find((candidate) => candidate.name === name)
  if (entry === undefined) throw new Error(`Missing ${name} palette entry`)
  return entry
}

const TILE_URL = 'https://backend.wplace.live/files/s0/tiles/0/0.png'

const filledTile = (index: number) =>
  encodeIndexedPngNow(TILE_SIZE, 201, new Uint8Array(TILE_SIZE * 201).fill(index))

/**
 * Serve Wplace's canvas tile 0,0 filled with `placedIndex` from `network`, through the page request
 * observer the pick answer rides on; `place` changes what the server holds. `readPick` reads canvas
 * pixel 100, 200 from the tile Wplace fetches now, as Wplace's world pick reads it, and `loadMap`
 * downloads the tile as the map does.
 */
const serveTile = (placedIndex: number) => {
  let placed = filledTile(placedIndex)
  const network = vi.fn(async () => new Response(placed))
  window.fetch = network as typeof fetch
  const requests = installPageRequestObserver(window)
  observeTileResponses()
  const readPick = async (): Promise<number[]> => {
    const response = await window.fetch(TILE_URL)
    const { width, pixels } = await decodePng(new Uint8Array(await response.arrayBuffer()))
    const at = (200 * width + 100) * 4
    return [...pixels.subarray(at, at + 4)]
  }
  const loadMap = async (): Promise<void> => {
    await (await window.fetch(TILE_URL)).arrayBuffer()
  }
  return {
    readPick,
    loadMap,
    network,
    place: (index: number) => {
      placed = filledTile(index)
    },
    restore: () => requests?.restore(),
  }
}

/**
 * Install the paint watcher and picker with the given simulated-input switches; the returned
 * teardown removes every listener they add.
 */
const installPicker = (simulatedInput: SimulatedInputSwitches): (() => void) => {
  setState({ simulatedInput })
  const removeListeners: (() => void)[] = []
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    add(type, listener, options)
    removeListeners.push(() => window.removeEventListener(type, listener, options))
  })
  const observers: MutationObserver[] = []
  const NativeObserver = MutationObserver
  vi.stubGlobal(
    'MutationObserver',
    class extends NativeObserver {
      constructor(callback: MutationCallback) {
        super(callback)
        observers.push(this)
      }
    },
  )
  watchPaintSelection()
  removeListeners.push(installHeldKeyTracker())
  installPickTileRoute()
  removeListeners.push(startColourPicker())
  return () => {
    for (const remove of removeListeners) remove()
    for (const observer of observers) observer.disconnect()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    setState({ simulatedInput: {} })
    document.body.replaceChildren()
    page.alliance = null
    page.artboard = { committed: [], draft: [] }
    page.mapShows = true
  }
}

it("reads the template colour into Wplace's world pick with translated controls in both icon themes", async () => {
  const white = colour('White')
  const black = colour('Black')
  const template = await addLocalTemplate(
    {
      id: 'picker-local',
      name: 'Local template',
      source: 'wplace',
      originX: 100,
      originY: 200,
      width: 1,
      height: 1,
      indices: new Uint8Array([white.index]),
      moved: 0,
      opaque: 1,
    },
    undefined,
    true,
  )
  document.body.innerHTML = `
    <div class="maplibregl-canvas-container"><canvas></canvas></div>
    <button class="btn-primary" aria-pressed="true"><svg><path></path></svg></button>
    <button id="color-${white.index + 1}" aria-label="Белый"></button>
  `
  const canvas = document.querySelector('canvas')
  const picker = document.querySelector('button')
  const path = picker?.querySelector('path')
  if (canvas === null || picker === null || path == null)
    throw new Error('Missing picker fixture controls')

  const tile = serveTile(black.index)
  let pick: Promise<number[]> | null = null
  canvas.addEventListener('click', () => {
    pick = tile.readPick()
  })
  const teardown = installPicker({})
  try {
    expect(isPaintOpen()).toBe(true)
    expect(overlayIndexAt(WORLD_TEMPLATE_SURFACE, 100, 200)).toBe(white.index)
    for (const label of ['Color Picker', 'Пипетка']) {
      picker.setAttribute('aria-label', label)
      for (const icon of ['M120-120v-190l358-358', 'M3 21h2v2H1v-4h2v2Z']) {
        path.setAttribute('d', icon)
        pick = null
        const at = { button: 0, clientX: 10, clientY: 10, bubbles: true, cancelable: true }
        canvas.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1 }))
        canvas.dispatchEvent(new MouseEvent('click', at))
        expect(await pick, `${label} with ${icon}`).toEqual([...white.rgb, 255])
      }
    }
  } finally {
    tile.restore()
    teardown()
    await removeLocalTemplate(template.id)
  }
})

it('answers the HQ picker from source pixels with every switch off, since HQ checks no input', async () => {
  const black = colour('Black')
  const red = colour('Red')
  const swatch = (name: string, rgb?: readonly number[]) =>
    `<button class="game-color-swatch" aria-pressed="false" aria-label="${name}"${
      rgb === undefined ? '' : ` style="background: rgb(${rgb.join(' ')})"`
    }></button>`
  document.body.innerHTML = `
    <dialog open>
      <div role="application"><div class="artboard-frame"><canvas></canvas></div></div>
      <button aria-label="Color Picker" aria-pressed="false"></button>
      <button aria-label="Eraser" aria-pressed="false"></button>
      ${swatch('Black', black.rgb)}${swatch('Red', red.rgb)}${swatch('Transparent')}
    </dialog>
  `
  const stage = document.querySelector<HTMLElement>('[role="application"]')
  const frame = document.querySelector<HTMLElement>('.artboard-frame')
  const canvas = document.querySelector('canvas')
  const picker = document.querySelector<HTMLButtonElement>('[aria-label="Color Picker"]')
  const eraser = document.querySelector<HTMLButtonElement>('[aria-label="Eraser"]')
  const swatches = [...document.querySelectorAll<HTMLButtonElement>('.game-color-swatch')]
  const redSwatch = swatches.find((each) => each.getAttribute('aria-label') === 'Red')
  if (
    stage === null ||
    frame === null ||
    canvas === null ||
    picker === null ||
    eraser === null ||
    redSwatch === undefined
  )
    throw new Error('Missing HQ fixture controls')
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10))
  page.alliance = {
    surface: { kind: 'alliance-headquarters', allianceId: 1 },
    stage,
    frame,
    draftId: null,
    bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
  }
  // A 10x10 HQ with one Black pixel at (1, 1); everything else is unpainted.
  const art = new Uint8Array(100).fill(TRANSPARENT_INDEX)
  art[11] = black.index
  page.artboard = {
    committed: [{ x: 0, y: 0, width: 10, height: 10, pixels: art, emptyIndex: TRANSPARENT_INDEX }],
    draft: [],
  }

  // Wplace's HQ drawer: a swatch leaves the picker armed, the eraser disarms it, and an armed
  // picker answers a pointer on the art itself instead of painting.
  const wplace: string[] = []
  const armed = () => picker.getAttribute('aria-pressed') === 'true'
  const arm = (on: boolean) => {
    picker.setAttribute('aria-pressed', String(on))
    picker.classList.toggle('btn-primary', on)
  }
  const select = (name: string) => {
    for (const each of swatches)
      each.setAttribute('aria-pressed', String(each.getAttribute('aria-label') === name))
  }
  const selected = () =>
    swatches
      .find((each) => each.getAttribute('aria-pressed') === 'true')
      ?.getAttribute('aria-label')
  picker.addEventListener('click', () => arm(true))
  for (const each of swatches)
    each.addEventListener('click', () => select(each.getAttribute('aria-label') ?? ''))
  eraser.addEventListener('click', () => {
    const on = eraser.getAttribute('aria-pressed') !== 'true'
    eraser.setAttribute('aria-pressed', String(on))
    if (on) arm(false)
  })
  canvas.addEventListener('pointerdown', () => {
    if (!armed()) {
      wplace.push('paint')
      return
    }
    wplace.push('pick')
    select('Transparent')
    arm(false)
  })
  const press = (x: number, y: number) => {
    const at = { button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1 }))
    canvas.dispatchEvent(new MouseEvent('click', at))
  }

  const teardown = installPicker({})
  try {
    picker.click()
    redSwatch.click()
    expect([selected(), armed()]).toEqual(['Red', true])

    // An unpainted pixel has no source colour, so Wplace's own picker must answer it.
    press(5.5, 5.5)
    expect([wplace, selected(), armed()]).toEqual([['pick'], 'Transparent', false])
    press(5.5, 5.5)
    expect(wplace).toEqual(['pick', 'paint'])

    // A painted pixel is answered from source pixels, and the picker still ends.
    picker.click()
    press(1.5, 1.5)
    await vi.waitFor(() =>
      expect([armed(), eraser.getAttribute('aria-pressed')]).toEqual([false, 'false']),
    )
    expect([wplace, selected()]).toEqual([['pick', 'paint'], 'Black'])
  } finally {
    teardown()
  }
})

it('leaves world picks to Wplace, whose tile read finds the template colour, and presses no swatch', async () => {
  const white = colour('White')
  const black = colour('Black')
  const template = await addLocalTemplate(
    {
      id: 'picker-default',
      name: 'Local template',
      source: 'wplace',
      originX: 100,
      originY: 200,
      width: 1,
      height: 1,
      indices: new Uint8Array([white.index]),
      moved: 0,
      opaque: 1,
    },
    undefined,
    true,
  )
  document.body.innerHTML = `
    <div class="maplibregl-canvas-container"><canvas></canvas></div>
    <button class="btn-primary" aria-label="Color Picker" aria-pressed="true"></button>
    <button id="color-${white.index + 1}" aria-label="White"></button>
  `
  const canvas = document.querySelector('canvas')
  const swatch = document.getElementById(`color-${white.index + 1}`)
  if (canvas === null || swatch === null) throw new Error('Missing picker fixture controls')
  const swatchClicks: boolean[] = []
  swatch.addEventListener('click', (event) => swatchClicks.push(event.isTrusted))

  // The canvas tile holds black under the template's white pixel.
  const tile = serveTile(black.index)
  // Wplace picks with its tool on the click, and with the middle button on the mousedown.
  const wplace: string[] = []
  const picks: Promise<number[]>[] = []
  for (const type of ['pointerdown', 'mousedown', 'click', 'auxclick'])
    canvas.addEventListener(type, (event) => {
      const { button } = event as MouseEvent
      if (!event.defaultPrevented) wplace.push(`${type}:${button}`)
      if ((type === 'click' && button === 0) || (type === 'mousedown' && button === 1))
        picks.push(tile.readPick())
    })

  const teardown = installPicker({})
  try {
    for (const button of [0, 1]) {
      const at = { button, clientX: 10, clientY: 10, bubbles: true, cancelable: true }
      canvas.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1 }))
      canvas.dispatchEvent(new MouseEvent('mousedown', at))
      canvas.dispatchEvent(new MouseEvent(button === 0 ? 'click' : 'auxclick', at))
    }
    expect(wplace).toEqual([
      'pointerdown:0',
      'mousedown:0',
      'click:0',
      'pointerdown:1',
      'mousedown:1',
      'auxclick:1',
    ])
    expect(swatchClicks).toEqual([])
    expect(await Promise.all(picks)).toEqual([
      [...white.rgb, 255],
      [...white.rgb, 255],
    ])
    expect(tile.network).not.toHaveBeenCalled()
    // Once the picking event is over, the map's own tile loads get the real tile.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await tile.readPick()).toEqual([...black.rgb, 255])
  } finally {
    tile.restore()
    teardown()
    await removeLocalTemplate(template.id)
  }
})

it('answers picks off the template from the tile the map loaded, and downloads it with that patch off', async () => {
  const white = colour('White')
  const black = colour('Black')
  document.body.innerHTML = `
    <div class="maplibregl-canvas-container"><canvas></canvas></div>
    <button class="btn-primary" aria-label="Color Picker" aria-pressed="true"></button>
    <button id="color-${white.index + 1}" aria-label="White"></button>
  `
  const canvas = document.querySelector('canvas')
  if (canvas === null) throw new Error('Missing picker fixture canvas')

  const tile = serveTile(black.index)
  // Wplace picks with its tool on the click, and with the middle button on the mousedown.
  let pick: Promise<number[]> | null = null
  canvas.addEventListener('click', () => {
    pick = tile.readPick()
  })
  canvas.addEventListener('mousedown', (event) => {
    if (event.button === 1) pick = tile.readPick()
  })
  const pickWith = (button: 0 | 1): Promise<number[]> | null => {
    pick = null
    const at = { button, clientX: 10, clientY: 10, bubbles: true, cancelable: true }
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1 }))
    canvas.dispatchEvent(new MouseEvent(button === 0 ? 'click' : 'mousedown', at))
    return pick
  }

  const teardown = installPicker({})
  try {
    // Start with no kept tiles, then the map loads the tile black, and someone paints it white.
    setWplacePatchEnabled('pick-tile', false)
    setWplacePatchEnabled('pick-tile', true)
    await tile.loadMap()
    tile.place(white.index)
    tile.network.mockClear()

    expect(await pickWith(0)).toEqual([...black.rgb, 255])
    expect(tile.network).not.toHaveBeenCalled()

    // Wplace refreshes only the tiles its map shows, so a copy of any other tile may be old.
    page.mapShows = false
    expect(await pickWith(0)).toEqual([...white.rgb, 255])
    expect(tile.network).toHaveBeenCalledTimes(1)
    page.mapShows = true
    await tile.loadMap()
    tile.place(black.index)
    tile.network.mockClear()

    // A middle-click off every template falls through to Wplace's pick even with drag picking on.
    setState({ simulatedInput: { 'keep-picking': true } })
    expect(await pickWith(1)).toEqual([...white.rgb, 255])
    expect(tile.network).not.toHaveBeenCalled()

    setWplacePatchEnabled('pick-tile', false)
    expect(await pickWith(0)).toEqual([...black.rgb, 255])
    expect(tile.network).toHaveBeenCalledTimes(1)
  } finally {
    setWplacePatchEnabled('pick-tile', true)
    tile.restore()
    teardown()
  }
})

it('keeps picking while the middle button drags only with its own switch on', async () => {
  const white = colour('White')
  const black = colour('Black')
  const template = await addLocalTemplate(
    {
      id: 'picker-drag',
      name: 'Local template',
      source: 'wplace',
      originX: 100,
      originY: 200,
      width: 2,
      height: 1,
      indices: new Uint8Array([white.index, black.index]),
      moved: 0,
      opaque: 2,
    },
    undefined,
    true,
  )
  document.body.innerHTML = `
    <div class="maplibregl-canvas-container"><canvas></canvas></div>
    <button id="color-${white.index + 1}" aria-label="White"></button>
    <button id="color-${black.index + 1}" aria-label="Black"></button>
  `
  const canvas = document.querySelector('canvas')
  if (canvas === null) throw new Error('Missing picker fixture canvas')
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(canvas)
  const pressed: string[] = []
  for (const swatch of document.querySelectorAll('button'))
    swatch.addEventListener('click', () => pressed.push(swatch.getAttribute('aria-label') ?? ''))
  // The mouse moves Wplace's world painting follows, real or forwarded by the picker.
  const moves: string[] = []
  const recordMove = (event: MouseEvent): void => {
    moves.push(`${isForwardedEvent(event) ? 'forwarded' : 'real'}:${event.clientX}`)
  }
  // Middle button down over White, dragged across to Black, released.
  // Like Chromium, send compatibility mouse events only while the pointerdown was not cancelled.
  const drag = (): void => {
    const at = { button: 1, buttons: 4, pointerId: 1, bubbles: true, cancelable: true }
    const moved = { ...at, button: -1, clientX: 30, clientY: 10 }
    const compatible = canvas.dispatchEvent(
      new PointerEvent('pointerdown', { ...at, clientX: 10, clientY: 10 }),
    )
    if (compatible) canvas.dispatchEvent(new MouseEvent('mousedown', { ...at, clientX: 10 }))
    canvas.dispatchEvent(new PointerEvent('pointermove', moved))
    if (compatible) canvas.dispatchEvent(new MouseEvent('mousemove', moved))
    canvas.dispatchEvent(
      new PointerEvent('pointerup', { ...at, buttons: 0, clientX: 30, clientY: 10 }),
    )
  }

  const teardown = installPicker({})
  window.addEventListener('mousemove', recordMove)
  try {
    // Wplace's own pick answers, and Wplace keeps following the real pointer.
    drag()
    expect(pressed).toEqual([])
    expect(moves).toEqual(['real:30'])

    // Dragging picks each colour, and Wplace sees the picker's moves instead of the real one.
    moves.length = 0
    setState({ simulatedInput: { 'keep-picking': true } })
    drag()
    expect(pressed).toEqual(['White', 'Black'])
    expect(moves.every((move) => move.startsWith('forwarded:'))).toBe(true)
  } finally {
    window.removeEventListener('mousemove', recordMove)
    teardown()
    await removeLocalTemplate(template.id)
  }
})
