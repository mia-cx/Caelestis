import * as m from '@caelestis/i18n/messages'
import {
  type DitheretteEngine,
  type DitheretteTemplateRecipe,
  PALETTE_SIZE,
  TEMPLATE_PROCESSORS,
  TEMPLATE_RECIPE_FORMAT,
  TRANSPARENT_INDEX,
  WPLACE_PALETTE,
} from '@caelestis/shared'
import { type Appearance, presetColours, withSetting } from '@caelestis/ui/appearance'
import {
  type Box,
  DEFAULT_STUDIO_LAYOUT,
  DEFAULT_STUDIO_SETTINGS,
  EditHistory,
  type FixedSides,
  FRAME_CORNERS,
  FRAME_CURSORS,
  FRAME_EDGES,
  type FrameHandle,
  type FramePoint,
  handlePoint,
  PREVIEW_OPACITY,
  placeSide,
  pulled,
  type StudioPaletteScope,
  type StudioSettings,
  studioRecipe,
  type TemplateStudioIntent,
  type TemplateStudioModel,
} from '@caelestis/ui/studio'
import type { Cell } from '../demo/artwork.js'
import { drawCells } from '../demo/render.js'
import { rawSetting, withDefaults } from '../setting.js'
import { runRecipe } from './pipeline.js'
import { PLANET_HEIGHT, PLANET_WIDTH, planet } from './planet.js'

/**
 * The homepage's template studio: a gas giant drawn in code, dithered by the userscript's own
 * Ditherette recipe and run, as a draft template on the story's map. The studio's real panels
 * (`StudioPanel.svelte`) edit it, and handles on the map move and resize it the way the
 * userscript's do (`@caelestis/ui/studio` frame geometry). Every change reruns Ditherette at the
 * new settings and size, latest settings first, as the userscript's studio does.
 *
 * Integration:
 * - Construct it in the browser when the studio slide nears; that starts loading Ditherette.
 * - `draw(ctx, view, appearance, dark, opacity)` every frame: the template through the overlay's
 *   renderer, then its frame and handles, all faded by `opacity`. `view` maps cells to canvas CSS
 *   pixels: x = ox + cellX * cs.
 * - Forward canvas pointer events in canvas CSS pixels: `down` (true when it took the press, so
 *   the map should not pan or paint), `move`, `up`, and `cursor` for hover. They hit-test against
 *   the view last drawn.
 * - `bounds()` is the draft's box in cells, to frame it with the camera. It changes as the
 *   visitor moves and resizes the planet.
 * - `model` is reactive; `onChange` also fires on every change, for a host that redraws only then.
 * - `undo()` and `redo()` step through its edits, settings and moves alike, with the userscript's
 *   step boundaries (`@caelestis/ui/studio` `EditHistory`); `canUndo` and `canRedo` are reactive.
 */

/** A view of the map: cell (x, y) draws at (ox + x * cs, oy + y * cs) in canvas CSS pixels. */
export interface StudioView {
  readonly cs: number
  readonly ox: number
  readonly oy: number
}

export interface StudioBounds {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** The draft's width on arrival, in cells. */
const START_WIDTH = 80
/** As in the userscript: settings rerun processing after this long without another change. */
const SETTLE_MS = 120
const DEFAULT_ALPHA_THRESHOLD = 128
/** The demo's start: error diffusion, whose organic grain suits cloud bands, in the free colours every painter has. */
const START_DITHER = 'floyd-steinberg'
const START_SCOPE: StudioPaletteScope = 'free'
/** No account is signed in here, so Owned is unavailable, as in the extension before login. */
const OWNED = null
const SCOPES: readonly StudioPaletteScope[] = ['all', 'free', 'premium', 'owned']
/**
 * The demo's surface, which sizes fit inside as the userscript fits them to an alliance canvas:
 * here the source's own size, so the draft never outgrows its pixels.
 */
const LIMIT = { width: PLANET_WIDTH, height: PLANET_HEIGHT }

/* Handles, as the userscript draws them (apps/userscript/src/templates/studio-frame.ts). */
const KNOB_PX = 10
const HIT_PX = 24
const TOUCH_HIT_PX = 44
const ACCENT = 'rgb(30 144 255)'
const HALO = 'rgb(0 0 0 / 0.45)'
const LABEL_FONT = '600 12px ui-sans-serif, system-ui, sans-serif'
const LABEL_GAP = 22

/** A cached render of the template larger than this, in device pixels, draws directly instead. */
const MAX_CACHE_PIXELS = 4096 * 4096

const DRAWABLE = WPLACE_PALETTE.filter((colour) => colour.index !== TRANSPARENT_INDEX)
const HEX = new Map(WPLACE_PALETTE.map((colour) => [colour.index, colour.hex]))

const sameColours = (left: readonly number[], right: readonly number[]): boolean =>
  left.length === right.length && left.every((index, position) => index === right[position])

const clampRound = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.round(value)))

/** White where the template may use it, as Ditherette web's matte default, else the first colour. */
const defaultMatte = (colours: readonly number[]): number =>
  colours.find((index) => HEX.get(index)?.toLowerCase() === '#ffffff') ?? colours[0] ?? 0

interface Result {
  readonly width: number
  readonly height: number
  /** Opaque pixels as cells, relative to the draft's top-left corner. */
  readonly cells: readonly Cell[]
}

/** Everything an edit changes, as undo puts it back. The crop and the source never change here. */
interface Edit {
  readonly settings: StudioSettings
  readonly palette: readonly number[]
  readonly origin: FramePoint
}

/** The studio as the visitor left it, so a reload brings back their planet and its settings. */
const savedStudio = rawSetting('studio')

const sameEdit = (left: Edit, right: Edit): boolean =>
  left.settings === right.settings &&
  left.palette === right.palette &&
  left.origin.x === right.origin.x &&
  left.origin.y === right.origin.y

/** The panels' intents that change the draft, as the userscript's studio counts them. */
const EDITS = new Set<TemplateStudioIntent['type']>([
  'scale',
  'reset-aspect',
  'size',
  'resize',
  'anchor',
  'scope',
  'colour',
  'alpha',
  'color-space',
  'dither',
  'origin',
  'centre',
])

/** A handle, or the inside of the draft, which moves it. */
type Grip = FrameHandle | 'move'

interface Drag {
  readonly grip: Grip
  readonly pointer: FramePoint
  readonly cs: number
  /** The draft's box in cells when the drag began. */
  readonly box: Box
  /** The cell point the drag started at: the grabbed handle, or the pointer inside the draft. */
  readonly start: FramePoint
  readonly shift: boolean
}

interface RenderCache {
  readonly canvas: HTMLCanvasElement
  readonly result: Result
  readonly key: string
  readonly cs: number
  readonly ratio: number
  /** CSS pixels around the cells, for the outline and markers that spill past them. */
  readonly margin: number
}

export class StudioScene {
  readonly #source = planet()
  readonly #crop = { x: 0, y: 0, width: PLANET_WIDTH, height: PLANET_HEIGHT }
  readonly #home: FramePoint
  readonly #onChange: (() => void) | undefined
  #settings: StudioSettings = {
    ...DEFAULT_STUDIO_SETTINGS,
    dither: { ...DEFAULT_STUDIO_SETTINGS.dither, algorithm: START_DITHER },
    output: { width: 1, height: 1, resize: 'area', anchor: 'center' },
    alpha: { mode: 'preserve', threshold: DEFAULT_ALPHA_THRESHOLD, matte: 0 },
  }
  #keepProportions = true
  #origin: FramePoint = { x: 0, y: 0 }
  #palette: readonly number[] = []
  #processing: TemplateStudioModel['processing'] = { state: 'idle' }
  #engine: DitheretteEngine | null = null
  #pixelCounts = new Uint32Array(PALETTE_SIZE)
  #result: Result | null = null
  #timer: ReturnType<typeof setTimeout> | undefined
  #job: AbortController | null = null
  #view: StudioView | null = null
  #drag: Drag | null = null
  /** The pointer's last place while a handle is held, for the size label. */
  #pointer: FramePoint | null = null
  #cache: RenderCache | null = null
  /** The cell size last drawn and when it changed, so the art renders afresh once a zoom rests. */
  #zoom = { cs: 0, at: 0 }
  readonly #history = new EditHistory<Edit>(sameEdit)
  #destroyed = false
  /** What the studio's panels show. Replaced on every change. */
  model = $state.raw<TemplateStudioModel>(this.#build())

  /** The planet starts centred on `centre`, in cells. */
  constructor(centre: FramePoint, options: { readonly onChange?: () => void } = {}) {
    // Read before the setup below publishes, and with it saves, the defaults.
    const saved = savedStudio.get()
    this.#home = centre
    this.#onChange = options.onChange
    this.#setPalette(presetColours(START_SCOPE, OWNED))
    this.#setScale(START_WIDTH / this.#crop.width)
    this.#centre()
    if (saved !== null) {
      const restored = withDefaults(
        { ...this.#edit(), keepProportions: this.#keepProportions },
        saved,
      )
      this.#settings = restored.settings
      this.#palette = restored.palette
      this.#origin = restored.origin
      this.#keepProportions = restored.keepProportions
    }
    this.#publish()
    void this.#process()
  }

  /** The draft's box in cells. */
  bounds(): StudioBounds {
    const { width, height } = this.#settings.output
    return { x: this.#origin.x, y: this.#origin.y, w: width, h: height }
  }

  /** Stop processing and drop any result still on its way. */
  destroy(): void {
    this.#destroyed = true
    clearTimeout(this.#timer)
    this.#job?.abort()
  }

  /* Drawing. */

  /** The draft through the overlay's renderer, then its frame and handles, faded by `opacity`. */
  draw(
    ctx: CanvasRenderingContext2D,
    view: StudioView,
    appearance: Appearance,
    dark: boolean,
    opacity = 1,
  ): void {
    this.#view = view
    if (opacity <= 0) return
    ctx.save()
    ctx.globalAlpha = opacity
    if (this.#result !== null) this.#drawArt(ctx, view, this.#result, appearance, dark, opacity)
    // The renderer leaves its own alpha behind.
    ctx.globalAlpha = opacity
    this.#drawFrame(ctx, view)
    ctx.restore()
  }

  /**
   * The template's cells, cached as one image per cell size and appearance so a resting or
   * moving draft costs one copy a frame. While the zoom changes the cached image scales; once it
   * has rested `SETTLE_MS` it renders afresh at the new size. Too large to cache, it draws only the
   * cells on screen.
   */
  #drawArt(
    ctx: CanvasRenderingContext2D,
    view: StudioView,
    result: Result,
    appearance: Appearance,
    dark: boolean,
    opacity: number,
  ) {
    const { cs } = view
    const left = view.ox + this.#origin.x * cs
    const top = view.oy + this.#origin.y * cs
    const ratio = ctx.getTransform().a || 1
    const key = `${dark}${JSON.stringify(appearance)}`
    const margin = Math.ceil(
      appearance.templateMarker.outlineThickness * cs + appearance.mismatchMarker.length / 2 + 2,
    )
    const span = (cells: number) => Math.ceil((cells * cs + margin * 2) * ratio)
    const cache = this.#cache
    const reusable =
      cache !== null && cache.result === result && cache.key === key && cache.ratio === ratio
    const now = performance.now()
    if (this.#zoom.cs !== cs) this.#zoom = { cs, at: now }
    if (!reusable || (cache.cs !== cs && now - this.#zoom.at >= SETTLE_MS)) {
      if (span(result.width) * span(result.height) > MAX_CACHE_PIXELS) {
        this.#cache = null
        const width = ctx.canvas.width / ratio
        const height = ctx.canvas.height / ratio
        const shown = result.cells.filter((cell) => {
          const x = left + cell.x * cs
          const y = top + cell.y * cs
          return (
            x + cs >= -margin && y + cs >= -margin && x <= width + margin && y <= height + margin
          )
        })
        drawCells(ctx, {
          cells: shown,
          unpainted: 1,
          cellSize: cs,
          originX: left,
          originY: top,
          // The renderer sets its own alpha, so the fade goes in through the overlay's opacity.
          appearance: withSetting(
            appearance,
            'template.opacity',
            appearance.templateMarker.opacity * opacity,
          ),
          dark,
        })
        return
      }
      const canvas = cache?.canvas ?? document.createElement('canvas')
      canvas.width = span(result.width)
      canvas.height = span(result.height)
      const layer = canvas.getContext('2d')
      if (!layer) return
      layer.setTransform(ratio, 0, 0, ratio, 0, 0)
      drawCells(layer, {
        cells: result.cells,
        unpainted: 1,
        cellSize: cs,
        originX: margin,
        originY: margin,
        appearance,
        dark,
      })
      this.#cache = { canvas, result, key, cs, ratio, margin }
    }
    const drawn = this.#cache
    if (drawn === null) return
    const scale = cs / drawn.cs
    ctx.save()
    ctx.imageSmoothingEnabled = false
    // On whole device pixels, so the cached cells keep the edges they were drawn with.
    const device = (value: number) => Math.round(value * ratio) / ratio
    ctx.drawImage(
      drawn.canvas,
      device(left - drawn.margin * scale),
      device(top - drawn.margin * scale),
      (drawn.canvas.width / ratio) * scale,
      (drawn.canvas.height / ratio) * scale,
    )
    ctx.restore()
  }

  /** The draft's box on screen, at its size now: the frame leads while a new size processes. */
  #screenBox(view: StudioView): Box {
    const { width, height } = this.#settings.output
    return {
      x: view.ox + this.#origin.x * view.cs,
      y: view.oy + this.#origin.y * view.cs,
      width: width * view.cs,
      height: height * view.cs,
    }
  }

  #drawFrame(ctx: CanvasRenderingContext2D, view: StudioView) {
    const box = this.#screenBox(view)
    ctx.save()
    ctx.lineWidth = 3
    ctx.strokeStyle = HALO
    ctx.strokeRect(box.x, box.y, box.width, box.height)
    ctx.lineWidth = 1.5
    ctx.strokeStyle = ACCENT
    ctx.strokeRect(box.x, box.y, box.width, box.height)
    ctx.fillStyle = '#fff'
    for (const handle of [...FRAME_CORNERS, ...FRAME_EDGES]) {
      const at = handlePoint(box, handle)
      ctx.fillRect(at.x - KNOB_PX / 2, at.y - KNOB_PX / 2, KNOB_PX, KNOB_PX)
      ctx.strokeRect(at.x - KNOB_PX / 2, at.y - KNOB_PX / 2, KNOB_PX, KNOB_PX)
    }
    // The size being made, under the pointer, while a handle is held.
    if (this.#drag !== null && this.#drag.grip !== 'move' && this.#pointer !== null) {
      const { width, height } = this.#settings.output
      const text = `${width} × ${height}`
      ctx.font = LABEL_FONT
      ctx.textBaseline = 'top'
      const textWidth = ctx.measureText(text).width
      const x = this.#pointer.x - textWidth / 2 - 6
      const y = this.#pointer.y + LABEL_GAP
      ctx.fillStyle = 'rgb(0 0 0 / 0.75)'
      ctx.fillRect(x, y, textWidth + 12, 20)
      ctx.fillStyle = '#fff'
      ctx.fillText(text, x + 6, y + 4)
    }
    ctx.restore()
  }

  /* Pointer gestures, in canvas CSS pixels. */

  #gripAt(point: FramePoint, touch: boolean): Grip | null {
    if (this.#view === null) return null
    const box = this.#screenBox(this.#view)
    const reach = (touch ? TOUCH_HIT_PX : HIT_PX) / 2
    for (const handle of [...FRAME_CORNERS, ...FRAME_EDGES]) {
      const at = handlePoint(box, handle)
      if (Math.abs(point.x - at.x) <= reach && Math.abs(point.y - at.y) <= reach) return handle
    }
    const inside =
      point.x >= box.x &&
      point.y >= box.y &&
      point.x < box.x + box.width &&
      point.y < box.y + box.height
    return inside ? 'move' : null
  }

  /** A press on a handle or inside the draft starts a drag. False leaves the press to the map. */
  down(point: FramePoint, event: PointerEvent): boolean {
    const view = this.#view
    if (view === null || event.button !== 0 || this.#drag !== null) return false
    const grip = this.#gripAt(point, event.pointerType !== 'mouse')
    if (grip === null) return false
    const box = { ...this.#origin, ...this.#settings.output }
    this.#drag = {
      grip,
      pointer: point,
      cs: view.cs,
      box,
      // A handle drags from where it sits, so grabbing anywhere in its target never jumps it.
      start:
        grip === 'move'
          ? { x: (point.x - view.ox) / view.cs, y: (point.y - view.oy) / view.cs }
          : handlePoint(box, grip),
      shift: event.shiftKey,
    }
    this.#pointer = point
    return true
  }

  /**
   * Drag on. Inside the draft moves it; corners keep its proportions and edges stretch, and
   * Shift swaps the two.
   */
  move(point: FramePoint, event?: { readonly shiftKey: boolean }): void {
    const drag = this.#drag
    if (drag === null) return
    this.#pointer = point
    const dx = (point.x - drag.pointer.x) / drag.cs
    const dy = (point.y - drag.pointer.y) / drag.cs
    const before = this.#edit()
    if (drag.grip === 'move') {
      this.#origin = { x: Math.round(drag.box.x + dx), y: Math.round(drag.box.y + dy) }
      this.#remember('origin', before)
      this.#publish()
      return
    }
    const shift = event?.shiftKey ?? drag.shift
    const lock = FRAME_CORNERS.includes(drag.grip) !== shift
    const at = { x: drag.start.x + dx, y: drag.start.y + dy }
    const { box, fixed } = pulled(drag.box, drag.grip, at, lock, 1)
    this.#resizeTo(box, fixed)
    this.#remember('scale', before)
    this.#reprocess()
  }

  /** Abandon the drag under way, putting the draft back where it found it. */
  cancel(): void {
    const drag = this.#drag
    if (drag === null) return
    this.move(drag.pointer, { shiftKey: drag.shift })
    this.up()
  }

  up(): void {
    if (this.#drag === null) return
    this.#drag = null
    this.#pointer = null
    this.#publish()
  }

  /** The cursor over `point`: the held grip's while dragging. */
  cursor(point: FramePoint): string | undefined {
    const grip = this.#drag?.grip ?? this.#gripAt(point, false)
    return grip === null ? undefined : FRAME_CURSORS[grip]
  }

  /* Settings, as the userscript's studio applies them (apps/userscript/src/ui/template-studio.ts). */

  /** Resize to `box`, in cells, keeping its `fixed` sides where they are. */
  #resizeTo(box: Box, fixed: FixedSides) {
    this.#setScales(box.width / this.#crop.width, box.height / this.#crop.height)
    const { width, height } = this.#settings.output
    this.#origin = {
      x: Math.round(placeSide(fixed.x, box.x, box.width, width)),
      y: Math.round(placeSide(fixed.y, box.y, box.height, height)),
    }
  }

  #setOutput(patch: Partial<StudioSettings['output']>) {
    this.#settings = { ...this.#settings, output: { ...this.#settings.output, ...patch } }
  }

  /** Scale the crop by `scaleX` across and `scaleY` down, shrunk evenly to fit the surface. */
  #setScales(scaleX: number, scaleY: number) {
    const crop = this.#crop
    const fit = Math.min(
      1,
      LIMIT.width / (crop.width * scaleX),
      LIMIT.height / (crop.height * scaleY),
    )
    this.#setOutput({
      width: Math.max(1, Math.round(crop.width * scaleX * fit)),
      height: Math.max(1, Math.round(crop.height * scaleY * fit)),
    })
  }

  #setScale(scale: number) {
    this.#setScales(scale, scale)
  }

  /** Output size over crop size, on the crop's longer side, as Ditherette web measures it. */
  #scale(): number {
    const { output } = this.#settings
    const crop = this.#crop
    return crop.width >= crop.height ? output.width / crop.width : output.height / crop.height
  }

  #stretched(): boolean {
    const scale = this.#scale()
    const { output } = this.#settings
    return (
      Math.round(this.#crop.width * scale) !== output.width ||
      Math.round(this.#crop.height * scale) !== output.height
    )
  }

  #centre() {
    const { width, height } = this.#settings.output
    this.#origin = {
      x: Math.round(this.#home.x - width / 2),
      y: Math.round(this.#home.y - height / 2),
    }
  }

  /** Use these colours. The palette never empties, and the matte stays one of them. */
  #setPalette(next: readonly number[]) {
    if (next.length === 0) return
    this.#palette = next
    if (!next.includes(this.#settings.alpha.matte)) this.#setAlpha({ matte: defaultMatte(next) })
  }

  #setAlpha(patch: Partial<StudioSettings['alpha']>) {
    const alpha = { ...this.#settings.alpha, ...patch }
    this.#settings = {
      ...this.#settings,
      alpha: {
        mode: alpha.mode,
        threshold: clampRound(alpha.threshold, 0, 255),
        matte: this.#palette.includes(alpha.matte) ? alpha.matte : defaultMatte(this.#palette),
      },
    }
  }

  /** Ditherette web's dither ranges: strength and tolerance in percent, Adaptive samples 4–100 px. */
  #setDither(patch: Partial<StudioSettings['dither']>) {
    const dither = { ...this.#settings.dither, ...patch }
    this.#settings = {
      ...this.#settings,
      dither: {
        ...dither,
        strength: clampRound(dither.strength, 0, 100),
        placementSampleSize: clampRound(dither.placementSampleSize, 4, 100),
        placementContrastThreshold: clampRound(dither.placementContrastThreshold, 0, 100),
        seed: dither.seed >>> 0,
      },
    }
  }

  /** Apply one of the studio panels' intents. Intents for panels the demo leaves out do nothing. */
  handle(intent: TemplateStudioIntent): void {
    if (intent.type === 'undo' || intent.type === 'redo') {
      this.#travel(intent.type)
      return
    }
    const before = EDITS.has(intent.type) ? this.#edit() : null
    const change = this.#apply(intent)
    if (before !== null) this.#remember(intent.type, before)
    if (change === 'artwork') this.#reprocess()
    else if (change === 'placement') this.#publish()
  }

  /* History, as the userscript's studio keeps it. */

  /** Whether there is an edit to step back through. Reactive. */
  get canUndo(): boolean {
    return this.model.history.undo
  }

  /** Whether there is an undone edit to step forward through. Reactive. */
  get canRedo(): boolean {
    return this.model.history.redo
  }

  /** Step back one edit: a burst of one kind, like a slider or a drag, is one step. */
  undo(): void {
    this.#travel('undo')
  }

  /** Step forward again through an undone edit. */
  redo(): void {
    this.#travel('redo')
  }

  #edit(): Edit {
    return { settings: this.#settings, palette: this.#palette, origin: this.#origin }
  }

  #remember(kind: string, before: Edit) {
    this.#history.remember(kind, before, this.#edit())
  }

  #travel(direction: 'undo' | 'redo') {
    const here = this.#edit()
    const edit = this.#history.travel(direction, here)
    if (edit === undefined) return
    this.#settings = edit.settings
    this.#palette = edit.palette
    this.#origin = edit.origin
    if (edit.settings !== here.settings || edit.palette !== here.palette) this.#reprocess()
    else this.#publish()
  }

  /** Apply `intent`, and say whether the artwork must rerun or only its place or a toggle changed. */
  #apply(intent: TemplateStudioIntent): 'artwork' | 'placement' | null {
    switch (intent.type) {
      case 'scale':
        if (!(intent.scale > 0)) return null
        this.#setScale(intent.scale)
        return 'artwork'
      case 'reset-aspect':
        if (!this.#stretched()) return null
        this.#setScale(this.#scale())
        return 'artwork'
      case 'size': {
        if (!(intent.pixels > 0)) return null
        // Kept proportions are the output's own, which may already be stretched.
        const { output } = this.#settings
        const scaleX = output.width / this.#crop.width
        const scaleY = output.height / this.#crop.height
        const across = intent.side === 'width'
        const ratio = intent.pixels / (across ? output.width : output.height)
        this.#setScales(
          across || this.#keepProportions ? scaleX * ratio : scaleX,
          !across || this.#keepProportions ? scaleY * ratio : scaleY,
        )
        return 'artwork'
      }
      case 'keep-proportions':
        this.#keepProportions = intent.on
        return 'placement'
      case 'resize':
        this.#setOutput({ resize: intent.resize })
        return 'artwork'
      case 'anchor':
        this.#setOutput({ anchor: intent.anchor })
        return 'artwork'
      case 'scope':
        this.#setPalette(presetColours(intent.scope, OWNED))
        return 'artwork'
      case 'colour': {
        const next = new Set(this.#palette)
        if (intent.selected) next.add(intent.index)
        else next.delete(intent.index)
        this.#setPalette([...next].sort((left, right) => left - right))
        return 'artwork'
      }
      case 'alpha':
        this.#setAlpha(intent.alpha)
        return 'artwork'
      case 'color-space':
        this.#settings = { ...this.#settings, colorSpace: intent.colorSpace }
        return 'artwork'
      case 'dither':
        this.#setDither(intent.dither)
        return 'artwork'
      case 'origin':
        this.#origin = { x: Math.round(intent.x), y: Math.round(intent.y) }
        return 'placement'
      case 'centre':
        this.#centre()
        return 'placement'
      default:
        return null
    }
  }

  /* Processing: latest settings win, and the draft follows. */

  #recipe(): DitheretteTemplateRecipe {
    const { output } = this.#settings
    return {
      format: TEMPLATE_RECIPE_FORMAT,
      processor: 'ditherette',
      processorVersion: TEMPLATE_PROCESSORS.ditherette,
      // Nothing is saved here, so the source needs no stored PNG to name.
      source: { sha256: '', width: PLANET_WIDTH, height: PLANET_HEIGHT },
      crop: this.#crop,
      width: output.width,
      height: output.height,
      palette: [...this.#palette],
      // The studio asks for the GPU; the run reports the engine that actually produced the pixels.
      engine: 'gpu',
      ditherette: studioRecipe(this.#settings),
    }
  }

  /** Rerun processing once settings stop changing. */
  #reprocess() {
    clearTimeout(this.#timer)
    this.#processing = { state: 'working', progress: null }
    this.#publish()
    this.#timer = setTimeout(() => void this.#process(), SETTLE_MS)
  }

  async #process() {
    this.#job?.abort()
    const job = new AbortController()
    this.#job = job
    const recipe = this.#recipe()
    this.#processing = { state: 'working', progress: null }
    this.#publish()
    try {
      const artwork = await runRecipe(recipe, this.#source, job.signal)
      if (job.signal.aborted || this.#destroyed) return
      const cells: Cell[] = []
      const counts = new Uint32Array(PALETTE_SIZE)
      artwork.indices.forEach((index, pixel) => {
        if (index === TRANSPARENT_INDEX) return
        counts[index] = (counts[index] ?? 0) + 1
        cells.push({
          x: pixel % recipe.width,
          y: Math.floor(pixel / recipe.width),
          colour: HEX.get(index) ?? '#000000',
          painted: null,
        })
      })
      this.#result = { width: recipe.width, height: recipe.height, cells }
      this.#pixelCounts = counts
      this.#engine = artwork.engine
      this.#processing = {
        state: 'ready',
        pixels: artwork.opaque,
        colours: counts.filter((count) => count > 0).length,
      }
    } catch (error) {
      if (job.signal.aborted || this.#destroyed) return
      const reason = error instanceof Error ? error.message : String(error)
      this.#processing = { state: 'failed', message: m.studio_demo_process_failed({ reason }) }
    }
    if (this.#job === job) this.#job = null
    this.#publish()
  }

  /* The model. */

  #paletteModel(): TemplateStudioModel['palette'] {
    const chosen = new Set(this.#palette)
    return {
      scope:
        SCOPES.find(
          (scope) =>
            (scope !== 'owned' || OWNED !== null) &&
            sameColours(presetColours(scope, OWNED), this.#palette),
        ) ?? null,
      ownedKnown: OWNED !== null,
      colours: DRAWABLE.map((colour) => ({
        index: colour.index,
        name: colour.name,
        hex: colour.hex,
        kind: colour.kind,
        selected: chosen.has(colour.index),
        pixels: this.#pixelCounts[colour.index] ?? 0,
      })),
    }
  }

  #publish() {
    savedStudio.set({ ...this.#edit(), keepProportions: this.#keepProportions })
    this.model = this.#build()
    this.#onChange?.()
  }

  #build(): TemplateStudioModel {
    const { output, alpha, colorSpace, dither } = this.#settings
    return {
      target: { kind: 'create', destination: '' },
      name: m.studio_demo_source(),
      source: { name: m.studio_demo_source(), width: PLANET_WIDTH, height: PLANET_HEIGHT },
      loadingSource: false,
      crop: this.#crop,
      cropping: null,
      output: {
        width: output.width,
        height: output.height,
        scale: this.#scale(),
        keepProportions: this.#keepProportions,
        stretched: this.#stretched(),
        resize: output.resize,
        anchor: output.anchor,
      },
      origin: this.#origin,
      palette: this.#paletteModel(),
      alpha,
      colorSpace,
      dither,
      effects: [],
      analysingFit: null,
      scopes: { stages: [], samples: {}, pending: false },
      engine: this.#engine,
      processing: this.#processing,
      history: { undo: this.#history.canUndo, redo: this.#history.canRedo },
      pending: false,
      layout: DEFAULT_STUDIO_LAYOUT,
      previewOpacity: PREVIEW_OPACITY.initial,
    }
  }
}
