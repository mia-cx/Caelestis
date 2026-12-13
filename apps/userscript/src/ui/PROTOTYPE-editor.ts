/**
 * PROTOTYPE, throwaway (#1184). The layered template editor's layout on real Wplace: a tool rail on
 * the left edge (a tool button that expands into a toolbar on phones), a docked layers panel on the
 * right (a bottom sheet on phones), per-layer settings in a popup, and Map / Editor / Both views.
 * The draft goes through the real template overlay. Tools do not draw; nothing is saved.
 */
import { PALETTE_RGB, TRANSPARENT_INDEX, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { canvasPixelAt, isMapInteractionTarget, viewportCentre } from '../map-view.js'
import { getState } from '../settings.js'
import { studioPreviewAppearance } from '../templates/appearance.js'
import { setTemplateDraft } from '../templates/catalog.js'
import { beginDraftPlacement, endDraftPlacement, isMoving } from '../templates/move.js'
import { PROTO_ICONS, PROTO_PIXEL_ICONS } from './PROTOTYPE-editor-icons.js'
import { applyWplaceTheme } from './theme.js'

type Kind = 'image' | 'draw' | 'text' | 'reference'
interface Layer {
  id: number
  kind: Kind
  name: string
  blend: string
  opacity: number
  visible: boolean
  locked: boolean
  source?: CanvasImageSource & { width: number; height: number }
  pass?: string
  filter?: string
  text?: string
  font?: string
  size?: number
  smooth?: boolean
  colour?: number
}

const BLENDS = ['Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'Difference']
const TOOLS = [
  ['select', 'arrow-selector-tool-outline', 'Select'],
  ['brush', 'brush-outline', 'Brush'],
  ['eraser', 'ink-eraser-outline', 'Eraser'],
  ['fill', 'format-color-fill', 'Fill'],
  ['pick', 'colorize-outline', 'Eyedropper'],
  ['marquee', 'select', 'Selection'],
  ['lasso', 'lasso-select', 'Lasso'],
  ['shape', 'shapes-outline', 'Shapes'],
  ['pen', 'ink-pen-outline', 'Pen'],
  ['text', 'title', 'Text'],
] as const
const HOST_ID = 'caelestis-proto-editor'
const HIDE_ID = 'caelestis-proto-hide'
/** Longest side of an imported image after its layer pass, in art pixels. */
const ART_MAX = 120
const TAP_SLOP = 5

const icon = (name: string): string =>
  `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">${(host?.dataset.caelestisStyle === 'pixel' ? PROTO_PIXEL_ICONS : PROTO_ICONS)[name] ?? ''}</svg>`

let nextId = 1
const fresh = () => ({
  phase: 'start' as 'start' | 'editing',
  open: true,
  view: 'map' as 'map' | 'editor' | 'both',
  tool: 'select' as string,
  toolsOpen: false,
  selected: false,
  layer: null as number | null,
  popover: null as number | null,
  addMenu: false,
  layers: [] as Layer[],
  art: { w: 64, h: 40 },
  origin: { x: 0, y: 0 },
})
let s = fresh()
let host: HTMLElement | null = null
let root: ShadowRoot | null = null

const layerOf = (id: number | null): Layer | undefined => s.layers.find((l) => l.id === id)
const canvas = (w: number, h: number): HTMLCanvasElement =>
  Object.assign(document.createElement('canvas'), { width: w, height: h })

// ---------- art ----------

const drawLayer = (layer: Layer): HTMLCanvasElement => {
  const { w, h } = s.art
  const c = canvas(w, h)
  const x = c.getContext('2d')
  if (x === null) return c
  if (layer.kind === 'image' && layer.source !== undefined) {
    x.imageSmoothingEnabled = layer.pass !== 'As is'
    x.imageSmoothingQuality = 'high'
    const scale = Math.min(w / layer.source.width, h / layer.source.height)
    x.drawImage(layer.source, 0, 0, layer.source.width * scale, layer.source.height * scale)
  } else if (layer.kind === 'text') {
    x.font = `${8 * (layer.size ?? 1)}px ${layer.font === 'FalseType Mono' ? 'FalseType' : (layer.font ?? 'FalseType')}`
    x.textBaseline = 'top'
    x.fillStyle = `rgb(${PALETTE_RGB[layer.colour ?? 0]?.join(',')})`
    x.fillText(layer.text ?? '', 2, 2)
    if (!layer.smooth) {
      const d = x.getImageData(0, 0, w, h)
      for (let i = 3; i < d.data.length; i += 4) d.data[i] = (d.data[i] ?? 0) > 110 ? 255 : 0
      x.putImageData(d, 0, 0)
    }
  } else if (layer.kind === 'reference') {
    x.strokeStyle = '#000'
    x.setLineDash([2, 2])
    x.strokeRect(w * 0.25 + 0.5, h * 0.2 + 0.5, w * 0.5, h * 0.5)
  }
  return c
}

/** Merge the visible layers, then the final pass snaps every pixel to the palette. */
const finalPass = (): { rgba: HTMLCanvasElement; indices: Uint8Array; opaque: number } => {
  const { w, h } = s.art
  const c = canvas(w, h)
  const x = c.getContext('2d', { willReadFrequently: true })
  const indices = new Uint8Array(w * h).fill(TRANSPARENT_INDEX)
  if (x === null) return { rgba: c, indices, opaque: 0 }
  for (const layer of s.layers) {
    if (!layer.visible || layer.kind === 'reference') continue
    x.globalAlpha = layer.opacity / 100
    x.globalCompositeOperation =
      layer.blend === 'Normal'
        ? 'source-over'
        : (layer.blend.toLowerCase() as GlobalCompositeOperation)
    x.drawImage(drawLayer(layer), 0, 0)
  }
  x.globalAlpha = 1
  x.globalCompositeOperation = 'source-over'
  const d = x.getImageData(0, 0, w, h)
  let opaque = 0
  for (let p = 0; p < w * h; p++) {
    const i = p * 4
    if ((d.data[i + 3] ?? 0) < 128) {
      d.data[i + 3] = 0
      continue
    }
    let best = 0
    let bestD = Number.POSITIVE_INFINITY
    PALETTE_RGB.forEach(([r, g, b], index) => {
      const dist =
        (r - (d.data[i] ?? 0)) ** 2 +
        (g - (d.data[i + 1] ?? 0)) ** 2 +
        (b - (d.data[i + 2] ?? 0)) ** 2
      if (dist < bestD) {
        bestD = dist
        best = index
      }
    })
    const [r, g, b] = PALETTE_RGB[best] ?? [0, 0, 0]
    d.data.set([r, g, b, 255], i)
    indices[p] = best
    opaque++
  }
  x.putImageData(d, 0, 0)
  return { rgba: c, indices, opaque }
}

const pushDraft = (art: ReturnType<typeof finalPass>): void => {
  setTemplateDraft(
    {
      id: 'draft-prototype',
      name: 'Prototype',
      source: 'image',
      originX: s.origin.x,
      originY: s.origin.y,
      width: s.art.w,
      height: s.art.h,
      indices: art.indices,
      moved: 0,
      opaque: art.opaque,
    },
    WORLD_TEMPLATE_SURFACE,
    studioPreviewAppearance(getState().studioPreviewOpacity),
  )
}

// ---------- selection on the map: nothing moves until it is selected ----------

const select = (on: boolean): void => {
  if (on === s.selected) return
  s.selected = on
  if (on)
    beginDraftPlacement((x, y) => {
      s.origin = { x, y }
    })
  else endDraftPlacement()
}

let press: { x: number; y: number } | null = null
const onDown = (e: PointerEvent): void => {
  press =
    s.phase === 'editing' && isMapInteractionTarget(e.target)
      ? { x: e.clientX, y: e.clientY }
      : null
}
const onUp = (e: PointerEvent): void => {
  if (press === null || Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_SLOP) return
  press = null
  const p = canvasPixelAt(e.clientX, e.clientY)
  if (p === null) return
  const inside =
    p.x >= s.origin.x &&
    p.x < s.origin.x + s.art.w &&
    p.y >= s.origin.y &&
    p.y < s.origin.y + s.art.h
  select(inside)
  render()
}

// ---------- UI ----------

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.app { --rail: 56px; --panel: 320px; --sheet: 76px; --gap: 10px; font: 14px/1.3 ui-sans-serif, system-ui, sans-serif; color: var(--caelestis-text, #111827); }
button, select, input { font: inherit; color: inherit; }
button { cursor: pointer; }
.surface { background: var(--caelestis-surface, #fff); box-shadow: 0 2px 12px rgb(0 0 0 / .18); pointer-events: auto; }
.icon-btn { width: 40px; height: 40px; display: grid; place-items: center; border: 0; background: none; border-radius: 10px; font-size: 22px; flex: none; }
.icon-btn[aria-pressed="true"] { background: #e0efff; color: #1e90ff; }
.icon-btn:disabled { opacity: .35; }
.pill { border-radius: 999px; display: flex; align-items: center; padding: 0 4px; height: 44px; }

.topbar { position: fixed; top: var(--gap); left: calc(var(--rail) + var(--gap)); right: calc(var(--panel-now) + var(--gap)); display: flex; gap: 8px; align-items: center; pointer-events: none; z-index: 3; }
.topbar > * { pointer-events: auto; }
.seg { display: flex; padding: 3px; gap: 2px; }
.seg button { border: 0; background: none; border-radius: 999px; height: 36px; padding: 0 14px; font-size: 13px; }
.seg button[aria-pressed="true"] { background: #111827; color: #fff; }
.spacer { flex: 1; }
.save { background: #1e90ff; color: #fff; border: 0; border-radius: 999px; height: 44px; padding: 0 18px; font-weight: 600; box-shadow: 0 2px 12px rgb(0 0 0 / .18); }

.rail { position: fixed; left: 0; top: 0; bottom: 0; width: var(--rail); display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 10px 0; z-index: 2; }
.toolbtn, .toolbar { display: none; }

.panel { position: fixed; right: 0; top: 0; bottom: 0; width: var(--panel); display: flex; flex-direction: column; z-index: 2; }
.panel-head { display: flex; align-items: center; gap: 8px; padding: 12px 12px 6px 16px; flex: none; }
.panel-head h1 { font-size: 15px; margin: 0; flex: 1; }
.handle { display: none; }
.body { overflow-y: auto; padding: 0 12px 16px; flex: 1; }
.panel.collapsed { display: none; }
.tab { position: fixed; right: 0; top: 70px; border-radius: 12px 0 0 12px; display: flex; align-items: center; gap: 6px; height: 44px; padding: 0 12px; border: 0; font-weight: 600; z-index: 2; }

.layer { display: grid; grid-template-columns: 36px 40px 1fr auto 36px; align-items: center; gap: 6px; min-height: 52px; border-radius: 10px; padding: 0 2px; cursor: pointer; }
.layer.on { background: #e0efff; }
.thumb { width: 40px; height: 30px; border-radius: 4px; background: repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 0 0 / 8px 8px; image-rendering: pixelated; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { font-size: 11px; color: #6b7280; }
.ref { font-size: 10px; color: #6b7280; border: 1px dashed #9ca3af; border-radius: 4px; padding: 0 4px; margin-left: 4px; }
h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; margin: 16px 4px 6px; display: flex; align-items: center; }
.link { border: 0; background: none; color: #1e90ff; font-size: 13px; text-transform: none; letter-spacing: 0; }
.menu { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 8px; }
.menu button { border: 1px solid #e5e7eb; background: #f3f4f6; border-radius: 8px; height: 34px; padding: 0 10px; font-size: 13px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 42px; }
.row select, .row input[type=text] { border: 1px solid #e5e7eb; border-radius: 8px; height: 34px; padding: 0 8px; background: #fff; max-width: 62%; }
.row input[type=range] { flex: 1; max-width: 62%; accent-color: #1e90ff; }
.sizes { display: flex; gap: 2px; background: #f3f4f6; border-radius: 8px; padding: 2px; }
.sizes button { border: 0; background: none; border-radius: 6px; width: 34px; height: 30px; }
.sizes button[aria-pressed="true"] { background: #fff; box-shadow: 0 1px 3px rgb(0 0 0 / .15); }
.switch { width: 40px; height: 24px; border-radius: 999px; background: #d1d5db; border: 0; position: relative; flex: none; }
.switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 999px; background: #fff; transition: left .15s; }
.switch[aria-checked="true"] { background: #1e90ff; }
.switch[aria-checked="true"]::after { left: 19px; }
.start { display: grid; gap: 8px; padding-top: 4px; }
.start button { display: flex; align-items: center; gap: 12px; height: 60px; border: 1px solid #e5e7eb; border-radius: 12px; background: #fff; padding: 0 16px; font-size: 15px; font-weight: 600; }
.start button svg { font-size: 24px; color: #1e90ff; }

.pop { position: fixed; right: calc(var(--panel) + 8px); width: 300px; border-radius: 14px; padding: 6px 14px 12px; z-index: 4; }
.pop h3 { margin: 6px 0 4px; font-size: 14px; display: flex; align-items: center; }
.pop .actions { display: flex; gap: 8px; margin-top: 8px; }
.pop .actions button { flex: 1; height: 36px; border-radius: 8px; border: 1px solid #e5e7eb; background: #f9fafb; display: flex; align-items: center; justify-content: center; gap: 6px; }
.scrim { display: none; }

.pane { position: fixed; top: 0; bottom: 0; left: var(--rail); right: var(--panel-now); background: #e5e7eb; pointer-events: auto; z-index: 1; }
.pane.half { right: calc((100vw - var(--rail) + var(--panel-now)) / 2); }
.pane canvas { width: 100%; height: 100%; image-rendering: pixelated; display: block; }

@media (max-width: 719px) {
  .app { --rail: 0px; --panel-now: 0px !important; }
  .rail, .tab { display: none; }
  .panel.collapsed { display: flex; }
  .topbar { left: var(--gap); right: var(--gap); gap: 6px; }
  .pill .icon-btn { width: 34px; }
  .seg button { padding: 0 10px; }
  .save { padding: 0 14px; }
  .panel { top: auto; left: 0; width: auto; height: var(--sheet); border-radius: 18px 18px 0 0; transition: height .2s; }
  .app.open .panel.editing { height: 58vh; }
  .app.open .panel:not(.editing) { height: auto; }
  .handle { display: grid; place-items: center; height: 18px; border: 0; background: none; flex: none; }
  .handle::before { content: ''; width: 40px; height: 5px; border-radius: 999px; background: #d1d5db; }
  .panel-head { padding: 0 12px 10px 16px; }
  .toolbtn { display: grid; position: fixed; left: 12px; bottom: calc(var(--sheet-now) + 12px); width: 52px; height: 52px; border-radius: 999px; border: 0; font-size: 24px; place-items: center; z-index: 3; }
  .toolbar { display: flex; position: fixed; left: 12px; right: 12px; bottom: calc(var(--sheet-now) + 12px); height: 56px; border-radius: 999px; align-items: center; gap: 2px; padding: 0 6px; overflow-x: auto; scrollbar-width: none; z-index: 3; }
  .app.tools-open .toolbtn { display: none; }
  .app:not(.tools-open) .toolbar { display: none; }
  .pane { left: 0; right: 0; bottom: var(--sheet-now); }
  .pane.half { right: 0; bottom: calc((100vh + var(--sheet-now)) / 2); }
  .pop { left: 0; right: 0; bottom: 0; width: auto; border-radius: 18px 18px 0 0; padding-bottom: 24px; top: auto !important; }
  .scrim { display: block; position: fixed; inset: 0; background: rgb(0 0 0 / .3); pointer-events: auto; z-index: 4; }
}
/* Wplace's pixel look, as the shared PixelStyles draw it: notched frames, bevelled buttons, square fields. */
:host([data-caelestis-style='pixel']) .app { font: 16px/1.25 var(--caelestis-font); }
:host([data-caelestis-style='pixel']) :is(.surface, .pill, .tab, .pop, .panel, .toolbtn, .toolbar, .layer, .thumb, .start button, .menu button, .pop .actions button, .switch, .switch::after, .sizes, .sizes button, .seg button, .icon-btn, .save) { border-radius: 0; }
:host([data-caelestis-style='pixel']) .surface {
  --pixel-edge: 2px; --pixel-inner: calc(100% - var(--pixel-edge) * 2);
  border: var(--pixel-edge) solid transparent;
  background:
    linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) top center / var(--pixel-inner) var(--pixel-edge),
    linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) bottom center / var(--pixel-inner) var(--pixel-edge),
    linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) left center / var(--pixel-edge) var(--pixel-inner),
    linear-gradient(var(--caelestis-pixel-ink), var(--caelestis-pixel-ink)) right center / var(--pixel-edge) var(--pixel-inner),
    linear-gradient(var(--caelestis-surface), var(--caelestis-surface)) center / var(--pixel-inner) 100%,
    linear-gradient(var(--caelestis-surface), var(--caelestis-surface)) center / 100% var(--pixel-inner);
  background-repeat: no-repeat; background-origin: border-box; background-clip: border-box;
  box-shadow: var(--caelestis-popover-shadow);
}
:host([data-caelestis-style='pixel']) :is(.panel, .rail, .pop) { --pixel-edge: 3px; box-shadow: inset -3px -3px 0 var(--caelestis-border), var(--caelestis-shadow); }
:host([data-caelestis-style='pixel']) :is(.save, .start button, .menu button, .pop .actions button, .seg button[aria-pressed="true"], .icon-btn[aria-pressed="true"], .sizes button[aria-pressed="true"], .tab, .toolbtn) {
  --fw: 2px; --depth: 4px; --frame: var(--caelestis-pixel-ink);
  --fill: var(--caelestis-pixel-button); --top: var(--caelestis-pixel-button-light); --bottom: var(--caelestis-pixel-button-shade);
  --inner: calc(100% - var(--fw) * 2);
  border: 0; box-shadow: none; color: var(--caelestis-text);
  background:
    linear-gradient(var(--frame), var(--frame)) top center / var(--inner) var(--fw) no-repeat border-box,
    linear-gradient(var(--frame), var(--frame)) bottom center / var(--inner) var(--fw) no-repeat border-box,
    linear-gradient(var(--frame), var(--frame)) left center / var(--fw) var(--inner) no-repeat border-box,
    linear-gradient(var(--frame), var(--frame)) right center / var(--fw) var(--inner) no-repeat border-box,
    linear-gradient(var(--top), var(--top)) left var(--fw) top var(--fw) / var(--inner) calc(var(--depth) - var(--fw)) no-repeat border-box,
    linear-gradient(var(--top), var(--top)) left var(--fw) top var(--fw) / calc(var(--depth) - var(--fw)) var(--inner) no-repeat border-box,
    linear-gradient(var(--bottom), var(--bottom)) right var(--fw) bottom var(--fw) / var(--inner) calc(var(--depth) - var(--fw)) no-repeat border-box,
    linear-gradient(var(--bottom), var(--bottom)) right var(--fw) bottom var(--fw) / calc(var(--depth) - var(--fw)) var(--inner) no-repeat border-box,
    linear-gradient(var(--fill), var(--fill)) center / var(--inner) 100% no-repeat border-box,
    linear-gradient(var(--fill), var(--fill)) center / 100% var(--inner) no-repeat border-box;
}
:host([data-caelestis-style='pixel']) :is(.seg button[aria-pressed="true"], .icon-btn[aria-pressed="true"], .sizes button[aria-pressed="true"]) {
  --fill: color-mix(in srgb, var(--caelestis-primary) 18%, var(--caelestis-surface));
  --top: color-mix(in srgb, var(--caelestis-primary) 80%, black);
  --bottom: color-mix(in srgb, var(--caelestis-primary) 35%, var(--caelestis-surface));
  --frame: var(--caelestis-primary);
}
:host([data-caelestis-style='pixel']) button.save { --fill: var(--caelestis-primary); --top: var(--caelestis-pixel-primary-light); --bottom: var(--caelestis-pixel-primary-shade); color: var(--caelestis-primary-content); }
:host([data-caelestis-style='pixel']) :is(.row select, .row input[type=text]) { border: 2px solid var(--caelestis-pixel-ink); border-radius: 0; box-shadow: inset 3px 3px 0 var(--caelestis-pixel-field-shade); background: var(--caelestis-surface); }
:host([data-caelestis-style='pixel']) .switch { border: 2px solid var(--caelestis-pixel-ink); }
:host([data-caelestis-style='pixel']) .switch::after { top: 1px; left: 1px; border: 2px solid var(--caelestis-pixel-ink); }
:host([data-caelestis-style='pixel']) .switch[aria-checked="true"]::after { left: 17px; }
:host([data-caelestis-style='pixel']) .layer.on { background: color-mix(in srgb, var(--caelestis-primary) 18%, var(--caelestis-surface)); outline: 2px solid var(--caelestis-primary); outline-offset: -2px; }
:host([data-caelestis-style='pixel']) .handle::before { border-radius: 0; background: var(--caelestis-pixel-ink); }
:host([data-caelestis-style='pixel']) .thumb { outline: 2px solid var(--caelestis-pixel-ink); outline-offset: -2px; }
:host([data-caelestis-style='pixel']) h2 { font-size: 14px; letter-spacing: 0; }
:host([data-caelestis-style='pixel']) svg { shape-rendering: crispEdges; }
/* Docked surfaces draw only the edge that meets the canvas; the viewport edge needs none. */
:host([data-caelestis-style='pixel']) :is(.panel, .rail) { border: 0; background: var(--caelestis-surface); box-shadow: none; }
:host([data-caelestis-style='pixel']) .panel { border-left: 3px solid var(--caelestis-pixel-ink); }
:host([data-caelestis-style='pixel']) .rail { border-right: 3px solid var(--caelestis-pixel-ink); }
@media (max-width: 719px) {
  :host([data-caelestis-style='pixel']) .panel { border-left: 0; border-top: 3px solid var(--caelestis-pixel-ink); }
}

`

const startBody = (): string => `
  <div class="start">
    <button data-start="import">${icon('add-photo-alternate-outline')}Import images</button>
    <button data-start="capture">${icon('screenshot-region-outline')}Capture from canvas</button>
    <button data-start="blank">${icon('draft-outline')}Blank</button>
  </div>`

const layerRows = (): string =>
  [...s.layers]
    .reverse()
    .map(
      (l) => `
    <div class="layer ${l.id === s.layer ? 'on' : ''}" data-layer="${l.id}">
      <button class="icon-btn" data-eye="${l.id}" title="${l.visible ? 'Hide' : 'Show'}">${icon(l.visible ? 'visibility-outline' : 'visibility-off-outline')}</button>
      <canvas class="thumb" width="${s.art.w}" height="${s.art.h}" data-thumb="${l.id}"></canvas>
      <span class="name">${l.name}${l.kind === 'reference' ? '<span class="ref">reference</span>' : ''}${l.locked ? ` ${icon('lock-outline')}` : ''}</span>
      <span class="meta">${l.blend === 'Normal' ? '' : l.blend}${l.opacity < 100 ? ` ${l.opacity}%` : ''}</span>
      <button class="icon-btn" data-more="${l.id}" title="Layer settings">${icon('more-horiz')}</button>
    </div>`,
    )
    .join('')

const editBody = (): string => `
  <h2>Layers<span class="spacer"></span><button class="link" data-act="add">${s.addMenu ? 'Close' : 'Add'}</button></h2>
  ${s.addMenu ? `<div class="menu">${['Images', 'Drawing', 'Text', 'Shape', 'Reference'].map((k) => `<button data-add="${k}">${k}</button>`).join('')}</div>` : ''}
  ${layerRows()}
  <h2>Final pass</h2>
  <div class="row">Palette<select><option>All colours</option><option>Free colours</option><option>My colours</option></select></div>
  <div class="row">Dither<select>${['None', 'Floyd–Steinberg', 'Bayer 4×4', 'Atkinson'].map((m) => `<option>${m}</option>`).join('')}</select></div>`

const popover = (l: Layer): string => `
  <div class="scrim" data-act="close-pop"></div>
  <div class="pop surface" role="dialog" aria-label="${l.name} settings">
    <h3>${l.name}<span class="spacer"></span><button class="icon-btn" data-act="close-pop" title="Close">${icon('close')}</button></h3>
    <div class="row">Blend<select data-prop="blend">${BLENDS.map((b) => `<option ${b === l.blend ? 'selected' : ''}>${b}</option>`).join('')}</select></div>
    <div class="row">Opacity<input type="range" min="0" max="100" value="${l.opacity}" data-prop="opacity"></div>
    <div class="row">Lock<button class="switch" role="switch" aria-checked="${l.locked}" data-toggle="locked"></button></div>
    ${
      l.kind === 'image'
        ? `<div class="row">Pass<select data-prop="pass">${['Convert', 'As is'].map((m) => `<option ${m === l.pass ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
           <div class="row">Resize filter<select data-prop="filter">${['Lanczos', 'Bilinear', 'Box', 'Nearest'].map((m) => `<option ${m === l.filter ? 'selected' : ''}>${m}</option>`).join('')}</select></div>`
        : ''
    }
    ${
      l.kind === 'text'
        ? `<div class="row">Text<input type="text" value="${l.text ?? ''}" data-prop="text"></div>
           <div class="row">Font<select data-prop="font">${['FalseType', 'FalseType Mono', 'Georgia', 'Choose a system font…'].map((m) => `<option ${m === l.font ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
           <div class="row">Size<div class="sizes">${[1, 2, 3, 4].map((n) => `<button data-size="${n}" aria-pressed="${l.size === n}">${n}×</button>`).join('')}</div></div>
           <div class="row">Smooth edges<button class="switch" role="switch" aria-checked="${l.smooth}" data-toggle="smooth"></button></div>`
        : ''
    }
    <div class="actions"><button data-act="dup">${icon('content-copy-outline')}Duplicate</button><button data-act="del">${icon('delete-outline')}Delete</button></div>
  </div>`

const tools = (): string =>
  TOOLS.map(
    ([id, ic, label]) =>
      `<button class="icon-btn" title="${label}" data-tool="${id}" aria-pressed="${s.tool === id}">${icon(ic)}</button>`,
  ).join('')

const render = (): void => {
  if (root === null) return
  const editing = s.phase === 'editing'
  const current = TOOLS.find(([id]) => id === s.tool) ?? TOOLS[0]
  const panelNow = s.open ? 'var(--panel)' : '0px'
  const sheetNow = s.open ? '58vh' : 'var(--sheet)'
  const popLayer = layerOf(s.popover)
  root.innerHTML = `<style>${CSS}</style>
  <div class="app ${s.open ? 'open' : ''} ${s.toolsOpen ? 'tools-open' : ''}" style="--panel-now:${panelNow};--sheet-now:${sheetNow}">
    ${editing && s.view !== 'map' ? `<div class="pane ${s.view === 'both' ? 'half' : ''}"><canvas></canvas></div>` : ''}
    <div class="topbar">
      <div class="surface pill"><button class="icon-btn" data-act="close" title="Close">${icon('close')}</button></div>
      ${
        editing
          ? `<div class="surface pill seg">${(['map', 'editor', 'both'] as const).map((v) => `<button data-view="${v}" aria-pressed="${s.view === v}">${{ map: 'Map', editor: 'Editor', both: 'Both' }[v]}</button>`).join('')}</div>
        <div class="spacer"></div>
        <div class="surface pill"><button class="icon-btn" title="Undo">${icon('undo')}</button><button class="icon-btn" title="Redo" disabled>${icon('redo')}</button></div>
        <button class="save" data-act="close">Save</button>`
          : ''
      }
    </div>
    ${
      editing
        ? `<div class="rail surface">${tools()}</div>
    <button class="toolbtn surface" data-act="tools" title="Tools">${icon(current[1])}</button>
    <div class="toolbar surface">${tools()}<span class="spacer"></span><button class="icon-btn" data-act="tools" title="Hide tools">${icon('chevron-left')}</button></div>`
        : ''
    }
    ${
      s.open
        ? `<div class="panel surface ${editing ? "editing" : ""}">
      <button class="handle" data-act="panel" aria-label="Collapse"></button>
      <div class="panel-head"><h1>${editing ? 'Layers' : 'New template'}</h1>${editing ? `<button class="icon-btn" data-act="panel" title="Collapse">${icon('expand-more')}</button>` : ''}</div>
      <div class="body">${editing ? editBody() : startBody()}</div>
    </div>`
        : `<div class="panel surface collapsed">
      <button class="handle" data-act="panel" aria-label="Expand"></button>
      <div class="panel-head"><h1>Layers · ${s.layers.length}</h1><button class="icon-btn" data-act="panel" title="Expand">${icon('expand-less')}</button></div>
    </div>
    <button class="tab surface" data-act="panel">${icon('layers-outline')}Layers · ${s.layers.length}${icon('chevron-left')}</button>`
    }
    ${popLayer !== undefined ? popover(popLayer) : ''}
  </div>`
  const art = finalPass()
  for (const thumb of root.querySelectorAll<HTMLCanvasElement>('canvas[data-thumb]')) {
    const l = layerOf(Number(thumb.dataset.thumb))
    if (l !== undefined) thumb.getContext('2d')?.drawImage(drawLayer(l), 0, 0)
  }
  const pane = root.querySelector<HTMLCanvasElement>('.pane canvas')
  if (pane !== null) drawEditor(pane, art.rgba)
  const pop = root.querySelector<HTMLElement>('.pop')
  const row = root.querySelector<HTMLElement>(`.layer[data-layer="${s.popover}"]`)
  if (pop !== null && row !== null)
    pop.style.top = `${Math.min(row.getBoundingClientRect().top, innerHeight - pop.offsetHeight - 12)}px`
  // The panel sheet hides Wplace's map under it on desktop: the drawn panel is panel-sized, so the
  // map is not pushed in this prototype. Phones keep the sheet over the map, as planned.
  if (editing) pushDraft(art)
}

const drawEditor = (c: HTMLCanvasElement, art: HTMLCanvasElement): void => {
  const r = c.getBoundingClientRect()
  c.width = r.width
  c.height = r.height
  const x = c.getContext('2d')
  if (x === null) return
  x.imageSmoothingEnabled = false
  const { w, h } = s.art
  const z = Math.max(1, Math.floor(Math.min((r.width - 40) / w, (r.height - 140) / h)))
  const ox = Math.round((r.width - w * z) / 2)
  const oy = Math.round((r.height - h * z) / 2)
  for (let y = 0; y < h; y++)
    for (let i = 0; i < w; i++) {
      x.fillStyle = (i + y) % 2 ? '#fff' : '#f0f0f0'
      x.fillRect(ox + i * z, oy + y * z, z, z)
    }
  x.drawImage(art, ox, oy, w * z, h * z)
  for (const ref of s.layers.filter((l) => l.kind === 'reference' && l.visible)) {
    x.globalAlpha = ref.opacity / 100
    x.drawImage(drawLayer(ref), ox, oy, w * z, h * z)
    x.globalAlpha = 1
  }
}

const newLayer = (kind: Kind, name: string, extra: Partial<Layer> = {}): Layer => ({
  id: nextId++,
  kind,
  name,
  blend: 'Normal',
  opacity: kind === 'reference' ? 50 : 100,
  visible: true,
  locked: false,
  ...extra,
})
const textLayer = (): Layer =>
  newLayer('text', 'Text', { text: 'patch', font: 'FalseType', size: 1, smooth: false, colour: 4 })

const pickImages = (): Promise<Layer[]> =>
  new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), {
      type: 'file',
      accept: 'image/*',
      multiple: true,
    })
    input.addEventListener('change', async () => {
      const files = [...(input.files ?? [])]
      const layers = await Promise.all(
        files.map(async (file) =>
          newLayer('image', file.name, {
            source: await createImageBitmap(file),
            pass: 'Convert',
            filter: 'Lanczos',
          }),
        ),
      )
      resolve(layers)
    })
    input.click()
  })

const begin = (layers: Layer[]): void => {
  const first = layers.find((l) => l.source !== undefined)?.source
  if (first !== undefined) {
    const scale = Math.min(1, ART_MAX / Math.max(first.width, first.height))
    s.art = {
      w: Math.max(1, Math.round(first.width * scale)),
      h: Math.max(1, Math.round(first.height * scale)),
    }
  }
  const centre = viewportCentre() ?? { x: 0, y: 0 }
  s.origin = { x: Math.round(centre.x - s.art.w / 2), y: Math.round(centre.y - s.art.h / 2) }
  s.layers = layers
  s.layer = layers.at(-1)?.id ?? null
  s.phase = 'editing'
  s.open = false
  render()
  select(true)
}

const onClick = async (e: Event): Promise<void> => {
  const target = e.target as Element
  const b = target.closest<HTMLElement>('button')
  const row = target.closest<HTMLElement>('.layer')
  const d = b?.dataset ?? {}
  const pop = layerOf(s.popover)
  if (d.start === 'import') {
    const layers = await pickImages()
    if (layers.length > 0) begin(layers)
    return
  }
  if (d.start === 'capture' || d.start === 'blank')
    return begin([newLayer('draw', 'Drawing'), textLayer()])
  if (d.act === 'close') return closeEditorPrototype()
  if (d.act === 'panel') s.open = !s.open
  else if (d.act === 'tools') s.toolsOpen = !s.toolsOpen
  else if (d.act === 'add') s.addMenu = !s.addMenu
  else if (d.act === 'close-pop') s.popover = null
  else if (d.act === 'dup' && pop !== undefined) {
    const copy = { ...pop, id: nextId++, name: `${pop.name} copy` }
    s.layers.splice(s.layers.indexOf(pop) + 1, 0, copy)
    s.popover = null
  } else if (d.act === 'del' && pop !== undefined) {
    s.layers = s.layers.filter((x) => x !== pop)
    s.popover = null
  } else if (d.add !== undefined) {
    const added =
      d.add === 'Images'
        ? await pickImages()
        : [
            d.add === 'Text'
              ? textLayer()
              : newLayer(d.add === 'Reference' ? 'reference' : 'draw', d.add),
          ]
    s.layers.push(...added)
    s.layer = added.at(-1)?.id ?? s.layer
    s.addMenu = false
  } else if (d.view !== undefined) s.view = d.view as typeof s.view
  else if (d.tool !== undefined) s.tool = d.tool
  else if (d.eye !== undefined) {
    const x = layerOf(Number(d.eye))
    if (x !== undefined) x.visible = !x.visible
  } else if (d.more !== undefined) {
    s.layer = Number(d.more)
    s.popover = s.popover === s.layer ? null : s.layer
  } else if (d.size !== undefined && pop !== undefined) pop.size = Number(d.size)
  else if (d.toggle !== undefined && pop !== undefined) {
    const key = d.toggle as 'locked' | 'smooth'
    pop[key] = !pop[key]
  } else if (b === null && row !== null) s.layer = Number(row.dataset.layer)
  else return
  render()
}

const onChange = (e: Event): void => {
  const input = e.target as HTMLInputElement
  const prop = input.dataset.prop as keyof Layer | undefined
  const l = layerOf(s.popover)
  if (prop === undefined || l === undefined) return
  ;(l as unknown as Record<string, unknown>)[prop] =
    prop === 'opacity' ? Number(input.value) : input.value
  if (prop === 'font' && input.value === 'Choose a system font…') l.font = 'Georgia'
  if (e.type === 'change') render()
  else pushDraft(finalPass())
}

/** Open the prototype editor over the map, hiding Wplace's own controls. */
export const openEditorPrototype = (): void => {
  if (host !== null || isMoving()) return
  s = fresh()
  const hide = Object.assign(document.createElement('style'), {
    id: HIDE_ID,
    textContent: `body * { visibility: hidden !important; }
      .maplibregl-canvas-container, .maplibregl-canvas-container *, #${HOST_ID} { visibility: visible !important; }`,
  })
  document.head.append(hide)
  host = Object.assign(document.createElement('div'), { id: HOST_ID })
  Object.assign(host.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '1004',
    pointerEvents: 'none',
  })
  root = host.attachShadow({ mode: 'open' })
  applyWplaceTheme(host)
  root.addEventListener('click', (e) => void onClick(e))
  root.addEventListener('change', onChange)
  root.addEventListener('input', onChange)
  document.body.append(host)
  window.addEventListener('pointerdown', onDown, true)
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('resize', render)
  render()
}

export const closeEditorPrototype = (): void => {
  select(false)
  setTemplateDraft(null)
  host?.remove()
  document.getElementById(HIDE_ID)?.remove()
  window.removeEventListener('pointerdown', onDown, true)
  window.removeEventListener('pointerup', onUp, true)
  window.removeEventListener('resize', render)
  host = null
  root = null
}

// PROTOTYPE: open from the console or a CDP check.
Object.assign(window, { __editorPrototype: openEditorPrototype })
