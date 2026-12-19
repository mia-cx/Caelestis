import * as m from '@caelestis/i18n/messages'
import { type TemplateSurface, TRANSPARENT_INDEX, WPLACE_PALETTE } from '@caelestis/shared'
import type {
  AppearanceEditorIntent,
  AppearanceEditorModel,
  AppearanceGroupKey,
} from '@caelestis/ui/elements'
import { cssPixelsPerCanvasPixel, redraw } from '../map-view.js'
import {
  getSurfaceAppearance,
  onlySelectedColourFor,
  previewSurfaceAppearance,
  setOnlySelectedColourFor,
  setState,
  setSurfaceAppearance,
} from '../settings.js'
import {
  type Appearance,
  type AppearanceSetting,
  type AppearanceSettingValue,
  appearanceSliders,
  DEFAULT_APPEARANCE,
  kindSliderLabel,
  MARKER_LABELS,
  markerField,
  markerReset,
  markerSetting,
  markerSettingOf,
  PIXEL_STYLE_PRESETS,
  pixelStylePresetOf,
  withMarkerUnit,
  withPixelStylePreset,
  withSetting,
} from '../templates/appearance.js'
import { hiddenColoursFor } from '../templates/colour-filter.js'
import {
  activeColourPreset,
  COLOUR_PRESETS,
  type ColourPresetId,
  hiddenForPreset,
} from '../templates/colour-presets.js'
import { ownedColours } from '../wplace-account.js'
import { isPaintOpen, selectedColour } from '../wplace-paint.js'
import type { AppearanceUpdater } from './overlay-appearance-state.js'

/**
 * One appearance editor over two stores: a canvas's defaults in the panel, and one template's own
 * values in its overlay menu. Both build the same model and read the same intents; only where a
 * change is kept differs.
 */

const isColourPreset = (id: string): id is ColourPresetId =>
  COLOUR_PRESETS.some(([preset]) => preset === id)

interface AppearanceSource {
  /** The values on screen, any unsaved preview included. */
  readonly values: Appearance
  /** What each slider resets to. */
  readonly defaults: Appearance
  /** Colours actually hidden on the canvas, after only-selected-colour. */
  readonly hidden: ReadonlySet<number>
  readonly disabled?: boolean
  /** Grey out the Owned preset while the account's colours are unknown. */
  readonly ownedUnknown?: boolean
}

/** The parts of the editor's model both stores share. */
export const appearanceEditorModel = ({
  values,
  defaults,
  hidden,
  disabled = false,
  ownedUnknown = false,
}: AppearanceSource): Pick<
  AppearanceEditorModel,
  'values' | 'defaults' | 'sliders' | 'pixelPresets' | 'colourPresets' | 'palette' | 'paintOpen'
> => {
  const activePixelPreset = pixelStylePresetOf(values.templateMarker)
  const activePreset = activeColourPreset(values.hiddenColours)
  return {
    values,
    defaults,
    sliders: appearanceSliders(values, defaults, cssPixelsPerCanvasPixel().x, disabled),
    pixelPresets: PIXEL_STYLE_PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      active: preset.id === activePixelPreset,
    })),
    colourPresets: COLOUR_PRESETS.map(([id, label]) => ({
      id,
      label: label(),
      active: id === activePreset,
      ...(id === 'owned' && ownedUnknown ? { disabled: true } : {}),
    })),
    palette: WPLACE_PALETTE.filter((colour) => colour.index !== TRANSPARENT_INDEX).map(
      (colour) => ({
        index: colour.index,
        name: colour.name,
        hex: colour.hex,
        kind: colour.kind,
        visible: !hidden.has(colour.index),
      }),
    ),
    paintOpen: isPaintOpen(),
  }
}

/** How a refusal names a setting: "mismatch marker size", "only under", "dimOthers". */
export const appearanceLabel = (setting: AppearanceSetting): string => {
  const marker = markerSettingOf(setting)
  if (marker !== null)
    return m.appearance_marker_setting({
      kind: marker.kind,
      setting: MARKER_LABELS[marker.key]().toLowerCase(),
    })
  return setting === 'unpaintedLimit' || setting === 'otherOpacity'
    ? kindSliderLabel(setting).toLowerCase()
    : setting
}

/** One change to save: what it touches, how a refusal names it, and the patch over stored values. */
export interface AppearanceChange {
  readonly properties: readonly string[]
  readonly label: string
  readonly patch: AppearanceUpdater
  /** Whether the stored values already say what was asked, for a store that retries. */
  readonly satisfied?: () => boolean
}

/** Where an appearance editor keeps what it changes. */
export interface AppearanceStore {
  /** Show a dragged value without saving it. */
  readonly preview: <Setting extends AppearanceSetting>(
    setting: Setting,
    value: AppearanceSettingValue<Setting>,
  ) => void
  /** Save the value a drag ended on, labelled for a refusal. */
  readonly commitPreview: <Setting extends AppearanceSetting>(
    setting: Setting,
    value: AppearanceSettingValue<Setting>,
    label: string,
  ) => void
  readonly commit: (change: AppearanceChange) => void
  readonly toggleColour: (index: number, visible: boolean) => void
  readonly layout?: (settled: boolean) => void
  /** A colour picker opened or closed; the host holds rebuilds while one is open. */
  readonly picker?: (open: boolean) => void
  readonly onlySelectedColour?: (on: boolean) => void
  readonly groupOwned?: (group: AppearanceGroupKey, owned: boolean) => void
}

/** Apply one editor intent to a store. */
export const handleAppearanceIntent = (
  store: AppearanceStore,
  intent: AppearanceEditorIntent,
): void => {
  switch (intent.type) {
    case 'layout':
      store.layout?.(intent.settled === true)
      break
    case 'picker':
      store.picker?.(intent.open)
      break
    case 'preview-number':
    case 'preview-colour':
      store.preview(intent.key, intent.value)
      break
    case 'preview-marker':
      store.preview(markerSetting(intent.kind, intent.key), intent.value)
      break
    case 'commit-number':
    case 'commit-colour':
      store.commitPreview(intent.key, intent.value, appearanceLabel(intent.key))
      break
    case 'commit-marker': {
      const setting = markerSetting(intent.kind, intent.key)
      store.commitPreview(setting, intent.value, appearanceLabel(setting))
      break
    }
    case 'set-boolean':
    case 'set-colour': {
      const { key, value } = intent
      store.commit({ properties: [key], label: key, patch: () => ({ [key]: value }) })
      break
    }
    case 'set-marker': {
      const setting = markerSetting(intent.kind, intent.key)
      const { value } = intent
      store.commit({
        properties: [setting],
        label: appearanceLabel(setting),
        patch: (base) => withSetting(base, setting, value),
      })
      break
    }
    case 'set-marker-unit': {
      const setting = markerSetting(intent.kind, intent.key)
      const field = markerField(intent.kind)
      // At the zoom the map shows now, so the marker looks the same on screen as it switches.
      const screenPerArt = cssPixelsPerCanvasPixel().x
      store.commit({
        properties: [field],
        label: appearanceLabel(setting),
        patch: (base) => ({
          [field]: withMarkerUnit(base[field], intent.key, intent.value, screenPerArt),
        }),
      })
      break
    }
    case 'reset-marker': {
      const { kind, style, on } = intent
      const patch = markerReset(kind, style, on)
      store.commit({
        properties: Object.keys(patch),
        label: m.appearance_marker_settings({ kind }),
        patch: () => patch,
      })
      break
    }
    case 'pixel-preset': {
      const preset = PIXEL_STYLE_PRESETS.find((candidate) => candidate.id === intent.id)
      if (preset === undefined) break
      store.commit({
        properties: ['templateMarker'],
        label: m.appearance_pixel_style_setting(),
        patch: (base) => ({ templateMarker: withPixelStylePreset(base.templateMarker, preset) }),
      })
      break
    }
    case 'colour-preset': {
      if (!isColourPreset(intent.id)) break
      const hiddenColours = hiddenForPreset(intent.id)
      store.commit({
        properties: ['hiddenColours'],
        label: m.appearance_colour_preset_setting(),
        patch: () => ({ hiddenColours }),
      })
      break
    }
    case 'toggle-colour':
      store.toggleColour(intent.index, intent.visible)
      break
    case 'only-selected-colour':
      store.onlySelectedColour?.(intent.value)
      break
    case 'set-group-owned':
      store.groupOwned?.(intent.group, intent.owned)
      break
  }
}

/** The panel's editor for a canvas's defaults: the world's, or one alliance canvas's. */
export const surfaceAppearanceModel = (surface: TemplateSurface): AppearanceEditorModel => {
  const values = getSurfaceAppearance(surface)
  const selected = selectedColour()
  const selectedColourName = selected === null ? undefined : WPLACE_PALETTE[selected]?.name
  return {
    variant: 'defaults',
    ...appearanceEditorModel({
      values,
      defaults: DEFAULT_APPEARANCE,
      hidden: new Set(hiddenColoursFor(values, surface)),
      ownedUnknown: ownedColours() === null,
    }),
    onlySelectedColour: onlySelectedColourFor(surface),
    showOnlySelectedColour: true,
    showMarkers: true,
    // Drafts are read from the world map's paint layer only.
    showOverflow: surface.kind === 'world',
    ...(selectedColourName === undefined ? {} : { selectedColourName }),
  }
}

/** The one write path for a canvas's defaults. */
const commitSurfaceAppearance = (surface: TemplateSurface, next: Appearance): void => {
  if (surface.kind !== 'world') {
    setSurfaceAppearance(surface, next)
    return
  }
  // The world keeps its hidden colours apart from the rest of its appearance.
  if (next.hiddenColours !== getSurfaceAppearance(surface).hiddenColours)
    setState({ hiddenColours: next.hiddenColours })
  else setState({ appearance: next })
}

type AppearanceSwitch = {
  [K in keyof Appearance]: Appearance[K] extends boolean ? K : never
}[keyof Appearance]

/** Flip one of a canvas's default switches, for shortcuts and rail buttons. */
export const toggleSurfaceAppearance = (surface: TemplateSurface, key: AppearanceSwitch): void => {
  const values = getSurfaceAppearance(surface)
  commitSurfaceAppearance(surface, { ...values, [key]: !values[key] })
}

/** Change a canvas's defaults from their current values, for shortcuts. */
export const updateSurfaceAppearance = (
  surface: TemplateSurface,
  update: (current: Appearance) => Appearance,
): void => commitSurfaceAppearance(surface, update(getSurfaceAppearance(surface)))

/**
 * A canvas's defaults as a store. Committed changes notify state listeners, which redraw; a
 * preview notifies nobody, so it redraws itself.
 */
export const surfaceAppearanceStore = (surface: TemplateSurface): AppearanceStore => {
  const commit = (next: Appearance): void => commitSurfaceAppearance(surface, next)
  return {
    preview: (setting, value) => {
      previewSurfaceAppearance(surface, withSetting(getSurfaceAppearance(surface), setting, value))
      redraw()
    },
    commitPreview: (setting, value) =>
      commit(withSetting(getSurfaceAppearance(surface), setting, value)),
    commit: ({ patch }) => {
      const values = getSurfaceAppearance(surface)
      commit({ ...values, ...patch(values) })
    },
    toggleColour: (index, visible) => {
      const values = getSurfaceAppearance(surface)
      const base =
        onlySelectedColourFor(surface) && isPaintOpen()
          ? hiddenColoursFor(values, surface)
          : values.hiddenColours
      const hidden = new Set(base)
      if (visible) hidden.delete(index)
      else hidden.add(index)
      if (surface.kind === 'world') {
        setState({ hiddenColours: [...hidden], onlySelectedColour: false })
      } else {
        setSurfaceAppearance(surface, { ...values, hiddenColours: [...hidden] })
        setOnlySelectedColourFor(surface, false)
      }
    },
    onlySelectedColour: (on) => setOnlySelectedColourFor(surface, on),
  }
}
