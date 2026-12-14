import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { setFeatureOn } from '../feature-switches.js'
import { getState, setState } from '../settings.js'
import { isPlain, studioPreviewAppearance } from '../templates/appearance.js'
import { clearAppearancePreview, setAppearancePreview } from '../templates/appearance-preview.js'
import {
  type PlacedTemplate,
  restyleTemplateDraft,
  setTemplateDraft,
  templateDraft,
} from '../templates/catalog.js'
import { cutPixels } from '../templates/sparse-pixels.js'
import { RenderScene } from './render-scene.js'

/** The colour picked in Wplace's paint drawer, which lives in Wplace's page. */
const paint = vi.hoisted(() => ({ selected: null as number | null }))
vi.mock('../wplace-paint.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../wplace-paint.js')>()),
  selectedColour: () => paint.selected,
}))

const shown: PlacedTemplate = {
  origin: 'local',
  id: 'settled',
  name: 'Settled',
  surface: WORLD_TEMPLATE_SURFACE,
  source: 'image',
  originX: 0,
  originY: 0,
  width: 2,
  height: 1,
  artwork: { pixels: cutPixels(2, 1, new Uint8Array([5, 6])) },
  moved: 0,
  opaque: 2,
  tiles: new Set(),
  visible: true,
  everPlaced: true,
  appearance: null,
  revision: 0,
  owns: [],
  folderId: null,
}

afterEach(() => {
  paint.selected = null
  setState({ hiddenColours: [] })
  clearAppearancePreview(shown.id)
  setTemplateDraft(null)
})

it('reuses a settled scene until something outside the template changes', () => {
  const scene = new RenderScene()
  const frame = (now: number) => scene.advanceTemplates([shown], WORLD_TEMPLATE_SURFACE, now)
  frame(0)
  const settled = frame(1000)
  expect(settled.animating).toBe(false)
  expect(frame(2000)).toBe(settled)

  // The global colour filter lives in state, not in the template.
  setState({ hiddenColours: [5] })
  frame(3000)
  const filtered = frame(4000).templates[0]?.palette
  expect(filtered?.[5 * 4 + 3]).toBe(0)
  expect(filtered?.[6 * 4 + 3]).toBe(255)

  // A slider gesture previews without touching state.
  setAppearancePreview(shown.id, 'template.opacity', 0.25)
  frame(5000)
  expect(frame(6000).templates[0]?.appearance.templateMarker.opacity).toBe(0.25)
})

// Proves: the studio's draft draws in full pixels at its own opacity with every colour and no
// markers, while every other template keeps the overlay appearance, and nothing writes to it.
it('draws the studio draft its own way and leaves every other template as it was', () => {
  const before = getState().appearance
  const global = { ...before, markMismatch: true }
  setState({ appearance: global, hiddenColours: [5] })
  onTestFinished(() => void setState({ appearance: before }))
  const { id, name, source, originX, originY, width, height, moved, opaque } = shown
  setTemplateDraft(
    {
      id: 'draft',
      name,
      source,
      originX,
      originY,
      width,
      height,
      moved,
      opaque,
      indices: new Uint8Array([5, 6]),
    },
    WORLD_TEMPLATE_SURFACE,
    studioPreviewAppearance(0.4),
  )
  const scene = new RenderScene()
  /** The other template and the draft, as this frame draws them. */
  const frame = (now: number) => {
    const placed = templateDraft()
    const [other, preview] = scene.advanceTemplates(
      placed === null ? [shown] : [shown, placed],
      WORLD_TEMPLATE_SURFACE,
      now,
    ).templates
    if (other?.template.id !== id || preview === undefined) throw new Error('both should draw')
    return { other, preview }
  }
  frame(0)
  const { other, preview } = frame(1000)
  scene.advanceMarkers([other, preview], null, 0)
  const [otherMarks, previewMarks] = scene.advanceMarkers([other, preview], null, 1000).templates
  expect(otherMarks?.mismatchFade).toBe(1)
  expect(previewMarks?.mismatchFade).toBe(0)
  expect(isPlain(preview.appearance.templateMarker)).toBe(true)
  expect(preview.appearance.templateMarker).toMatchObject({ opacity: 0.4, outline: false })
  expect(preview.palette?.[5 * 4 + 3]).toBe(255)
  expect(other.appearance.templateMarker).toEqual(global.templateMarker)
  expect(other.palette?.[5 * 4 + 3]).toBe(0)

  restyleTemplateDraft(studioPreviewAppearance(0.8))
  frame(2000)
  expect(frame(3000).preview.appearance.templateMarker.opacity).toBe(0.8)
  expect(getState().appearance).toBe(global)

  // Following the paint selection filters saved templates, never the draft being judged.
  setState({ onlySelectedColour: true })
  onTestFinished(() => void setState({ onlySelectedColour: false }))
  paint.selected = 5
  frame(4000)
  const following = frame(5000)
  expect(following.other.palette?.[5 * 4 + 3]).toBe(255)
  expect(following.other.palette?.[6 * 4 + 3]).toBe(0)
  expect(following.preview.palette?.[5 * 4 + 3]).toBe(255)
  expect(following.preview.palette?.[6 * 4 + 3]).toBe(255)
})

// Proves: switching a marker feature or Selected colour off on a settled scene clears what it drew.
it('follows feature switches once a template has settled', () => {
  const before = getState().appearance
  setState({
    appearance: { ...before, markMismatch: true, markSelectedColour: true },
    onlySelectedColour: true,
  })
  onTestFinished(() => void setState({ appearance: before, onlySelectedColour: false }))
  onTestFinished(() => {
    for (const id of ['mismatch-markers', 'target-markers', 'selected-colour'] as const)
      setFeatureOn(id, true)
  })
  paint.selected = 5
  const scene = new RenderScene()
  const frame = (now: number) => {
    const templates = scene.advanceTemplates([shown], WORLD_TEMPLATE_SURFACE, now).templates
    return { templates, markers: scene.advanceMarkers(templates, paint.selected, now).templates }
  }
  frame(0)
  const settled = frame(1000)
  expect(settled.markers[0]?.mismatchFade).toBe(1)
  expect(settled.markers[0]?.selectedFades).toEqual([{ index: 5, fade: 1 }])
  expect(settled.templates[0]?.palette?.[6 * 4 + 3]).toBe(0)

  setFeatureOn('mismatch-markers', false)
  setFeatureOn('target-markers', false)
  setFeatureOn('selected-colour', false)
  frame(2000)
  const off = frame(3000)
  expect(off.markers[0]?.mismatchFade).toBe(0)
  expect(off.markers[0]?.selectedFades.some(({ fade }) => fade > 0)).toBe(false)
  expect(off.templates[0]?.palette?.[6 * 4 + 3]).toBe(255)
})
