import {
  encodeIndexedPng,
  TRANSPARENT_INDEX,
  WORLD_PIXELS,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import { registerCaelestisUi } from '@caelestis/ui/elements'
import { DEFAULT_STUDIO_LAYOUT, type EffectLayer } from '@caelestis/ui/studio'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The confirmation dialog is the author's answer; each test gives it.
vi.mock('../src/ui/notification-host.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ui/notification-host.js')>()),
  requestConfirmation: vi.fn(async () => true),
}))

// Wplace's account, which a test can hold back to load after the studio opens.
const account = vi.hoisted(() => ({
  owned: null as ReadonlySet<number> | null,
  load: Promise.resolve(),
}))
vi.mock('../src/wplace-account.js', async (original) => ({
  ...(await original<typeof import('../src/wplace-account.js')>()),
  ownedColours: () => account.owned,
  loadAccount: () => account.load,
}))

import { templateDraft } from '../src/templates/catalog.js'
import { processRecipe } from '../src/templates/import.js'
import type { ImportedTemplate } from '../src/templates/template-record.js'
import { requestConfirmation } from '../src/ui/notification-host.js'
import {
  closeTemplateStudio,
  handleTemplateStudioIntent,
  openTemplateStudio,
  templateStudioModel,
} from '../src/ui/template-studio.js'
import { celesteRoom, firstDifference, warmUp } from './celeste.js'
import { installBitmapDecoder } from './image-decoder.js'

/** Open the studio on `png` and wait for its first result. */
const openOn = async (
  target: Parameters<typeof openTemplateStudio>[0],
  png: Uint8Array<ArrayBuffer>,
) => {
  expect(openTemplateStudio(target)).toBe(true)
  // Every Wplace colour and no dithering, so palette art keeps every pixel.
  handleTemplateStudioIntent({ type: 'scope', scope: 'all' })
  handleTemplateStudioIntent({ type: 'dither', dither: { strength: 0 } })
  handleTemplateStudioIntent({
    type: 'file',
    file: new File([png], 'room.png', { type: 'image/png' }),
  })
  await ready()
}

/** Open the studio on the Celeste room, for the case that checks every pixel of real artwork. */
const openOnRoom = async (target: Parameters<typeof openTemplateStudio>[0]) => {
  const { room, png } = await celesteRoom()
  await openOn(target, png)
  return room
}

/**
 * A small image wider than an alliance picture, one column in each opaque palette colour in turn,
 * premium ones included, for cases about the studio's controls rather than its pixels.
 */
const small = { width: 96, height: 48 }
const smallPng = encodeIndexedPng(
  small.width,
  small.height,
  Uint8Array.from({ length: small.width * small.height }, (_, at) => (at % small.width) % 63),
).then((png) => Uint8Array.from(png))

/** Open the studio on the small image. */
const openOnImage = async (target: Parameters<typeof openTemplateStudio>[0]) => {
  installBitmapDecoder()
  await openOn(target, await smallPng)
  return small
}

const ready = () =>
  vi.waitFor(() => expect(templateStudioModel().processing.state).toBe('ready'), {
    timeout: 5_000,
  })

const saved = (save: ReturnType<typeof vi.fn>): ImportedTemplate =>
  save.mock.calls.at(-1)?.[0] as ImportedTemplate

afterEach(() => {
  closeTemplateStudio()
  account.owned = null
  account.load = Promise.resolve()
})

describe('template studio', () => {
  beforeAll(warmUp)

  it('creates a template that matches palette art pixel for pixel, where the author placed it, and that its recipe rebuilds', async () => {
    const save = vi.fn(async () => true)
    const room = await openOnRoom({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save,
    })
    handleTemplateStudioIntent({ type: 'origin', x: 1_200, y: 3_400 })
    handleTemplateStudioIntent({ type: 'save' })
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())

    const template = saved(save)
    expect(template).toMatchObject({
      name: 'room',
      originX: 1_200,
      originY: 3_400,
      width: room.width,
      height: room.height,
      opaque: room.opaque,
    })
    expect(firstDifference(template.indices, room.indices)).toBe(-1)
    const authoring = template.authoring
    if (authoring === undefined) throw new Error('the template has no authoring')
    const rebuilt = await processRecipe(authoring.source, authoring.recipe, template)
    expect(firstDifference(rebuilt.indices, room.indices)).toBe(-1)
  })

  it('offers Owned once the account loads, even when it owns no premium colours', async () => {
    let loaded = (): void => {}
    account.load = new Promise((resolve) => {
      loaded = resolve
    })
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const shown = () =>
      document.querySelector('caelestis-template-studio')?.model.palette.ownedKnown
    expect(shown()).toBe(false)

    account.owned = new Set()
    loaded()
    await vi.waitFor(() => expect(shown()).toBe(true))
  })

  it('analyses a palette fit again when its look changes during the analysis', async () => {
    await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const paletteFit = (look: 'fitted' | 'vivid'): EffectLayer => ({
      id: 'fit',
      name: 'Palette fit',
      step: {
        effect: 'palette-fit',
        enabled: true,
        look,
        space: 'oklab',
        strength: 1,
        curves: null,
      },
    })
    const analysed = async () => {
      await vi.waitFor(() => expect(templateStudioModel().analysingFit).toBeNull())
      const step = templateStudioModel().effects[0]?.step
      return step?.effect === 'palette-fit' ? step : undefined
    }
    handleTemplateStudioIntent({ type: 'effects', effects: [paletteFit('vivid')] })
    handleTemplateStudioIntent({ type: 'analyse-fit', layer: 'fit' })
    const vivid = (await analysed())?.curves
    expect(vivid).not.toBeNull()

    handleTemplateStudioIntent({ type: 'effects', effects: [paletteFit('fitted')] })
    handleTemplateStudioIntent({ type: 'analyse-fit', layer: 'fit' })
    handleTemplateStudioIntent({ type: 'effects', effects: [paletteFit('vivid')] })
    expect(await analysed()).toMatchObject({ look: 'vivid', curves: vivid })
  })

  it('keeps the scopes marked stale until the new result is sampled', async () => {
    await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const scopes = () => templateStudioModel().scopes
    handleTemplateStudioIntent({ type: 'scopes-shown', shown: true })
    await vi.waitFor(() => expect(scopes()).toMatchObject({ pending: false }))

    handleTemplateStudioIntent({ type: 'color-space', colorSpace: 'srgb' })
    // A stage change samples the previous result while the new one processes.
    handleTemplateStudioIntent({ type: 'scope-stages', stages: ['output'] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(templateStudioModel().processing.state).toBe('working')
    expect(scopes().pending).toBe(true)

    await ready()
    await vi.waitFor(() => expect(scopes().pending).toBe(false))
    handleTemplateStudioIntent({ type: 'scope-stages', stages: ['source', 'output'] })
    handleTemplateStudioIntent({ type: 'scopes-shown', shown: false })
  })

  it('fits and centres a new image on the alliance canvas it is for', async () => {
    const surface = { kind: 'alliance-picture', allianceId: 7 } as const
    await openOnImage({ kind: 'create', destination: 'Local', surface, save: async () => true })
    const { output, origin } = templateStudioModel()
    // The image is wider than a 64 × 64 alliance picture.
    expect(Math.max(output.width, output.height)).toBe(64)
    expect(templateDraft()).toMatchObject({
      originX: origin.x,
      originY: origin.y,
      width: output.width,
      height: output.height,
    })
    expect(origin.x).toBe(Math.round(32 - output.width / 2))
    expect(origin.y).toBe(Math.round(32 - output.height / 2))
  })

  // Proves a PNG from Blue Marble's "Download all templates" opens where it was on the map.
  it('places a Blue Marble download at the position its file name records', async () => {
    installBitmapDecoder()
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    handleTemplateStudioIntent({
      type: 'file',
      file: new File([await smallPng], '1231-47-183-593_My-Template.png', { type: 'image/png' }),
    })
    await ready()

    expect(templateStudioModel()).toMatchObject({
      name: 'My-Template',
      origin: { x: 1_231_183, y: 47_593 },
    })
  })

  it('waits for an image still loading before it saves', async () => {
    const save = vi.fn(async () => true)
    await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save,
    })
    // The next image's site has not answered yet.
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}))
    handleTemplateStudioIntent({ type: 'url', url: 'https://example.com/next.png' })
    expect(templateStudioModel().loadingSource).toBe(true)

    handleTemplateStudioIntent({ type: 'save' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(save).not.toHaveBeenCalled()
  })

  it('ignores a paste during a save, so a failed save leaves the image ready to save again', async () => {
    let answer = (_saved: boolean): void => {}
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save,
    })
    handleTemplateStudioIntent({ type: 'save' })
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())

    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [new File([await smallPng], 'next.png', { type: 'image/png' })] },
    })
    window.dispatchEvent(paste)
    answer(false)
    await vi.waitFor(() => expect(templateStudioModel().pending).toBe(false))
    expect(templateStudioModel().loadingSource).toBe(false)
  })

  it('saves nothing while the artwork is still processing', async () => {
    const save = vi.fn(async () => true)
    await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save,
    })
    handleTemplateStudioIntent({ type: 'color-space', colorSpace: 'srgb' })
    expect(templateStudioModel().processing.state).toBe('working')

    handleTemplateStudioIntent({ type: 'save' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(save).not.toHaveBeenCalled()
    await ready()
  })

  it('keeps sampling the scopes of a studio reopened while it closes', async () => {
    const target = {
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    } as const
    openTemplateStudio(target)
    handleTemplateStudioIntent({ type: 'scopes-shown', shown: true })
    // Reopened mid-close, the studio keeps its element, whose Scopes window never left the screen.
    closeTemplateStudio()
    await openOnRoom(target)
    await vi.waitFor(() => expect(templateStudioModel().scopes.samples.output).toBeDefined())
    handleTemplateStudioIntent({ type: 'scopes-shown', shown: false })
  })

  it('keeps what a window holds while the author drags it', async () => {
    registerCaelestisUi()
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const root = document.querySelector('caelestis-template-studio')?.shadowRoot
    const field = () =>
      root?.querySelector<HTMLInputElement>('[data-window="dimensions"] input[type="number"]')
    await vi.waitFor(() => expect(field()).toBeTruthy())
    // Typed, not yet committed.
    const typed = field()
    if (typed == null) throw new Error('the dimensions window has no field')
    typed.value = '123'
    const before = templateStudioModel().layout

    const pointer = { button: 0, pointerId: 1, bubbles: true, clientX: 40, clientY: 40 }
    root
      ?.querySelector('[data-window="dimensions"] header')
      ?.dispatchEvent(new PointerEvent('pointerdown', pointer))
    window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientX: 400 }))
    window.dispatchEvent(new PointerEvent('pointerup', { ...pointer, clientX: 400 }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(templateStudioModel().layout).not.toEqual(before)
    expect(field()?.value).toBe('123')
  })

  it('drags a tab out of its group without selecting it first', async () => {
    registerCaelestisUi()
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    // By default Size is in front, Dither behind it.
    handleTemplateStudioIntent({ type: 'layout', layout: DEFAULT_STUDIO_LAYOUT })
    const root = document.querySelector('caelestis-template-studio')?.shadowRoot
    const tab = () => root?.querySelector('[data-tab="dither"]')
    await vi.waitFor(() => expect(tab()).toBeTruthy())

    const pointer = { button: 0, pointerId: 1, bubbles: true, clientX: 500, clientY: 40 }
    tab()?.dispatchEvent(new PointerEvent('pointerdown', pointer))
    window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientY: 400 }))
    window.dispatchEvent(new PointerEvent('pointerup', { ...pointer, clientY: 400 }))
    await vi.waitFor(() =>
      expect(templateStudioModel().layout.frames.at(-1)?.root).toMatchObject({
        panels: ['dither'],
      }),
    )
  })

  it('moves a window by its header with every panel in it, on top of the others', async () => {
    registerCaelestisUi()
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const inside = {
      kind: 'split',
      axis: 'column',
      children: [
        { kind: 'tabs', panels: ['palette'], active: 'palette', collapsed: false },
        { kind: 'tabs', panels: ['effects'], active: 'effects', collapsed: false },
      ],
    } as const
    // The window that moves starts behind the other.
    handleTemplateStudioIntent({
      type: 'layout',
      layout: {
        frames: [
          { place: { edge: 'start', x: 300, y: 100 }, root: inside },
          {
            place: { edge: 'end', x: 56, y: 72 },
            root: {
              kind: 'tabs',
              panels: ['dimensions', 'dither'],
              active: 'dimensions',
              collapsed: false,
            },
          },
        ],
      },
    })
    const root = document.querySelector('caelestis-template-studio')?.shadowRoot
    // The header's empty end, past the tabs, of the lower panel in the window.
    const header = () => root?.querySelector('[data-window="effects"] [role="tablist"]')
    await vi.waitFor(() => expect(header()).toBeTruthy())

    const pointer = { button: 0, pointerId: 1, bubbles: true, clientX: 500, clientY: 300 }
    header()?.dispatchEvent(new PointerEvent('pointerdown', pointer))
    window.dispatchEvent(
      new PointerEvent('pointermove', { ...pointer, clientX: 560, clientY: 340 }),
    )
    window.dispatchEvent(new PointerEvent('pointerup', { ...pointer, clientX: 560, clientY: 340 }))
    // Moved by the pointer's travel from where it was laid out, which the test DOM puts at 0, 0.
    await vi.waitFor(() =>
      expect(templateStudioModel().layout.frames.at(-1)).toEqual({
        place: { edge: 'start', x: 60, y: 40 },
        root: inside,
      }),
    )
    expect(templateStudioModel().layout.frames).toHaveLength(2)
  })

  it('keeps the page when something other than an image is dropped on the studio', async () => {
    registerCaelestisUi()
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    await vi.waitFor(() =>
      expect(
        document.querySelector('caelestis-template-studio')?.shadowRoot?.querySelector('.studio'),
      ).toBeTruthy(),
    )
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        types: ['Files'],
        files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })],
      },
    })
    window.dispatchEvent(drop)
    // The browser would otherwise open the file in place of Wplace.
    expect(drop.defaultPrevented).toBe(true)
    expect(templateStudioModel().source).toBeNull()
  })

  it('leaves a panel in place when the browser cancels its drag', async () => {
    registerCaelestisUi()
    openTemplateStudio({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const root = document.querySelector('caelestis-template-studio')?.shadowRoot
    const header = () => root?.querySelector('[data-window="dimensions"] header')
    await vi.waitFor(() => expect(header()).toBeTruthy())
    const before = templateStudioModel().layout

    const pointer = { button: 0, pointerId: 1, bubbles: true, clientX: 40, clientY: 40 }
    header()?.dispatchEvent(new PointerEvent('pointerdown', pointer))
    window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientX: 400 }))
    window.dispatchEvent(new PointerEvent('pointercancel', { ...pointer, clientX: 400 }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(templateStudioModel().layout).toEqual(before)
  })

  it('undoes an enlargement against the canvas edge without drawing the larger artwork', async () => {
    const image = await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const edge = WORLD_PIXELS - image.width
    handleTemplateStudioIntent({ type: 'origin', x: edge, y: 100 })
    handleTemplateStudioIntent({ type: 'scale', scale: 2 })
    await ready()
    expect(templateStudioModel().origin.x).toBe(WORLD_PIXELS - image.width * 2)

    handleTemplateStudioIntent({ type: 'undo' })
    await ready()
    expect(templateStudioModel()).toMatchObject({
      origin: { x: edge, y: 100 },
      output: { width: image.width, height: image.height },
    })
  })

  it('crops only on Apply, leaving what stays of the image where it was on the map', async () => {
    const image = await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    handleTemplateStudioIntent({ type: 'origin', x: 1_000, y: 2_000 })
    const whole = { x: 0, y: 0, width: image.width, height: image.height }
    const part = { x: 10, y: 5, width: 40, height: 30 }

    handleTemplateStudioIntent({ type: 'crop-mode', on: true })
    handleTemplateStudioIntent({ type: 'crop-draft', crop: part })
    expect(templateStudioModel()).toMatchObject({ crop: whole, cropping: { draft: part } })
    handleTemplateStudioIntent({ type: 'crop-mode', on: false })
    expect(templateStudioModel()).toMatchObject({ crop: whole, cropping: null })

    handleTemplateStudioIntent({ type: 'crop-mode', on: true })
    handleTemplateStudioIntent({ type: 'crop-draft', crop: part })
    handleTemplateStudioIntent({ type: 'crop-apply' })
    await ready()
    expect(templateStudioModel()).toMatchObject({
      crop: part,
      cropping: null,
      origin: { x: 1_010, y: 2_005 },
      output: { width: 40, height: 30 },
    })
  })

  it('starts a replacement inside the template’s size, then lets it take any size', async () => {
    const image = await openOnImage({
      kind: 'replace',
      name: 'Tall',
      server: 'Test server',
      surface: WORLD_TEMPLATE_SURFACE,
      width: 10,
      height: 40,
      origin: { x: 500, y: 700 },
      save: async () => true,
    })
    const fit = Math.min(10 / image.width, 40 / image.height)
    expect(templateStudioModel()).toMatchObject({
      origin: { x: 500, y: 700 },
      output: {
        width: Math.round(image.width * fit),
        height: Math.round(image.height * fit),
        stretched: false,
      },
    })

    handleTemplateStudioIntent({ type: 'keep-proportions', on: false })
    handleTemplateStudioIntent({ type: 'size', side: 'height', pixels: 90 })
    expect(templateStudioModel().output.height).toBe(90)
    await ready()
  })

  it('reopens a padded saved source on its painted pixels, at the template’s place', async () => {
    installBitmapDecoder()
    // A 40x20 source with a centred 20x20 square the server kept, and a pixel at each end the
    // saved crop leaves out.
    const indices = new Uint8Array(40 * 20).fill(TRANSPARENT_INDEX)
    for (let y = 0; y < 20; y++) indices.fill(1, y * 40 + 10, y * 40 + 30)
    indices[0] = 1
    indices[40 * 20 - 1] = 1
    const png = Uint8Array.from(await encodeIndexedPng(40, 20, indices))
    openTemplateStudio(
      {
        kind: 'replace',
        name: 'Square',
        server: 'Test server',
        surface: WORLD_TEMPLATE_SURFACE,
        width: 20,
        height: 20,
        origin: { x: 500, y: 700 },
        save: async () => true,
      },
      {
        image: new Blob([png], { type: 'image/png' }),
        name: 'Square',
        saved: { crop: { x: 5, y: 0, width: 30, height: 20 } },
      },
    )
    await ready()
    expect(templateStudioModel()).toMatchObject({
      crop: { x: 10, y: 0, width: 20, height: 20 },
      output: { width: 20, height: 20 },
      origin: { x: 500, y: 700 },
    })
  })

  it('stretches one side while proportions are not kept, and both while they are', async () => {
    const image = await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    handleTemplateStudioIntent({ type: 'keep-proportions', on: false })
    handleTemplateStudioIntent({ type: 'size', side: 'width', pixels: image.width * 2 })
    expect(templateStudioModel().output).toMatchObject({
      width: image.width * 2,
      height: image.height,
    })

    // Kept proportions are the stretched ones now.
    handleTemplateStudioIntent({ type: 'keep-proportions', on: true })
    handleTemplateStudioIntent({ type: 'size', side: 'height', pixels: image.height * 2 })
    expect(templateStudioModel().output).toMatchObject({
      width: image.width * 4,
      height: image.height * 2,
    })
    await ready()
  })

  it('resets a stretched size to the image’s own proportions, keeping its longer side', async () => {
    const image = await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const shorter = image.width >= image.height ? 'height' : 'width'
    handleTemplateStudioIntent({ type: 'keep-proportions', on: false })
    handleTemplateStudioIntent({ type: 'size', side: shorter, pixels: image[shorter] * 3 })
    expect(templateStudioModel().output.stretched).toBe(true)

    handleTemplateStudioIntent({ type: 'reset-aspect' })
    expect(templateStudioModel().output).toMatchObject({
      width: image.width,
      height: image.height,
      stretched: false,
    })
    // One step back to the stretched size.
    handleTemplateStudioIntent({ type: 'undo' })
    expect(templateStudioModel().output[shorter]).toBe(image[shorter] * 3)
    await ready()
  })

  it('undoes and redoes edits, reprocessing the artwork each way', async () => {
    await openOnImage({
      kind: 'create',
      destination: 'Local',
      surface: WORLD_TEMPLATE_SURFACE,
      save: async () => true,
    })
    const colours = () => templateStudioModel().processing
    const full = colours()
    handleTemplateStudioIntent({ type: 'scope', scope: 'free' })
    await ready()
    const free = colours()
    expect(free).not.toEqual(full)

    handleTemplateStudioIntent({ type: 'undo' })
    await ready()
    expect(templateStudioModel()).toMatchObject({
      palette: { scope: 'all' },
      processing: full,
      // Settings chosen before the image loaded belong to no image, so they are not undoable.
      history: { undo: false, redo: true },
    })

    handleTemplateStudioIntent({ type: 'redo' })
    await ready()
    expect(templateStudioModel()).toMatchObject({ palette: { scope: 'free' }, processing: free })
  })

  it('replaces only after the author confirms, keeping the template’s place and name', async () => {
    const save = vi.fn(async () => true)
    const image = small
    await openOnImage({
      kind: 'replace',
      name: 'Prologue',
      server: 'Test server',
      surface: WORLD_TEMPLATE_SURFACE,
      width: image.width,
      height: image.height,
      origin: { x: 500, y: 700 },
      save,
    })
    // A new version may be larger than the one it replaces.
    handleTemplateStudioIntent({ type: 'scale', scale: 2 })
    await ready()

    vi.mocked(requestConfirmation).mockResolvedValueOnce(false)
    handleTemplateStudioIntent({ type: 'save' })
    await vi.waitFor(() => expect(requestConfirmation).toHaveBeenCalledOnce())
    // A declined save leaves the studio free to ask again; one that went ahead would still be saving.
    handleTemplateStudioIntent({ type: 'save' })
    await vi.waitFor(() => expect(requestConfirmation).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(saved(save)).toMatchObject({
      name: 'Prologue',
      originX: 500,
      originY: 700,
      width: image.width * 2,
      height: image.height * 2,
    })
  })
})
