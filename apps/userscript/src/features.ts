import * as m from '@caelestis/i18n/messages'
import type { SettingsFeatureGroupModel } from '@caelestis/ui/elements'
import { startCaptureRuns } from './capture-runs.js'
import { startClaims } from './claims.js'
import { warn } from './debug.js'
import { startEventErase } from './event-erase.js'
import { featureOn, featureOver, loadFeatureSwitches, onFeatureChange } from './feature-switches.js'
import { installKeyboardShortcuts } from './keyboard-shortcuts.js'
import type { Stop } from './listeners.js'
import { redraw } from './map-view.js'
import { stopMeasuring } from './measure.js'
import { startPaintPaletteProgress } from './palette-decoration.js'
import { startOtherPainters } from './presence.js'
import { startShiftPaint } from './shift-paint.js'
import { startChargeForecast } from './ui/charge-forecast.js'
import { startChallenges } from './ui/event-challenges.js'
import { startFinishCalendar } from './ui/finish-calendar.js'
import { startFriends } from './ui/friends-menu.js'
import { startLevelCalculator } from './ui/level-calculator.js'
import { startColourPicker } from './wplace-picker.js'

/**
 * Every Caelestis feature a painter can switch on or off, on Settings' Features page.
 *
 * A feature switched off is inert: no UI, no drawing, no listeners, no network, and its shortcuts
 * do nothing. Its layout items leave the screen and edit layout's hidden tray, and come back where
 * the layout keeps them when it is switched on again. Hiding an item in edit layout never switches
 * its feature off.
 *
 * To add a feature: give it an entry here, with `start` doing everything it does and returning how
 * to undo it. Its layout items name it as their `feature` (`ui/layout-items.ts`), and so do its
 * shortcuts (`keyboard-shortcuts.ts`). The Features page lists it from here.
 */

interface Feature {
  readonly id: string
  readonly label: string
  /** Only where the label alone doesn't say what switching it off takes away. */
  readonly hint?: string
  readonly group: FeatureGroup
  /** On, unless the painter switched it off. */
  readonly on: boolean
  /**
   * When it ends for good, in Unix milliseconds, as an event's feature does. From then on it is
   * switched off and the Features page no longer lists it.
   */
  readonly until?: number
  /** Start the feature; returns how to stop it. */
  readonly start: () => Stop
}

type FeatureGroup = 'Map' | 'Markers' | 'Painting' | 'Charges'

/** The groups, in the order the Features page lists them. */
const GROUPS: readonly FeatureGroup[] = ['Map', 'Markers', 'Painting', 'Charges']
const GROUP_LABELS: Record<FeatureGroup, () => string> = {
  Map: m.settings_map,
  Markers: m.feature_group_markers,
  Painting: m.shortcuts_category_painting,
  Charges: m.feature_group_charges,
}

/** Features drawn by a renderer that is always there, which asks `featureOn` every frame. */
const drawnByRenderer = (): Stop => {
  redraw()
  return redraw
}

// Each `start` calls its import rather than naming it: the settings view reads this list, which
// closes an import cycle, and a bare name read while that cycle evaluates would not be set yet.
export const FEATURES = [
  {
    id: 'tile-borders',
    label: m.settings_tile_borders(),
    group: 'Map',
    on: true,
    start: drawnByRenderer,
  },
  {
    id: 'hide-painted-art',
    label: m.feature_hide_painted_art(),
    hint: m.feature_hide_painted_art_hint(),
    group: 'Map',
    on: true,
    start: drawnByRenderer,
  },
  {
    id: 'other-painters',
    label: m.settings_page_painters(),
    group: 'Map',
    on: true,
    start: () => startOtherPainters(),
  },
  { id: 'claims', label: m.claim_bar_claims(), group: 'Map', on: true, start: () => startClaims() },
  {
    id: 'capture-lobby',
    label: m.capture_lobby(),
    hint: m.feature_capture_lobby_hint(),
    group: 'Map',
    on: true,
    start: () => startCaptureRuns(),
  },
  {
    id: 'measure',
    label: m.feature_measure(),
    hint: m.feature_measure_hint(),
    group: 'Map',
    on: true,
    // Idle until its button is pressed; switched off, a measurement in progress ends.
    start: () => () => stopMeasuring(),
  },
  {
    id: 'friends',
    label: m.friends_title(),
    hint: m.feature_friends_hint(),
    group: 'Map',
    on: true,
    start: () => startFriends(),
  },
  {
    id: 'finish-calendar',
    label: m.finish_calendar_label(),
    hint: m.feature_finish_calendar_hint(),
    group: 'Map',
    on: true,
    start: () => startFinishCalendar(),
  },
  {
    id: 'event-challenges',
    label: m.event_challenges_title(),
    hint: m.feature_event_challenges_hint(),
    group: 'Map',
    on: true,
    // The first moment of 2027 where the painter is.
    until: new Date(2027, 0, 1).getTime(),
    start: () => startChallenges(),
  },
  {
    id: 'selected-colour',
    label: m.feature_selected_colour(),
    group: 'Markers',
    on: true,
    start: drawnByRenderer,
  },
  {
    id: 'mismatch-markers',
    label: m.appearance_mismatch_markers(),
    group: 'Markers',
    on: true,
    start: drawnByRenderer,
  },
  {
    id: 'target-markers',
    label: m.appearance_target_markers(),
    group: 'Markers',
    on: true,
    start: drawnByRenderer,
  },
  {
    id: 'overflow-markers',
    label: m.appearance_overflow_markers(),
    group: 'Markers',
    on: true,
    start: drawnByRenderer,
  },
  {
    id: 'colour-picker',
    label: m.feature_colour_picker(),
    hint: m.feature_colour_picker_hint(),
    group: 'Painting',
    on: true,
    start: () => startColourPicker(),
  },
  {
    id: 'shift-paint',
    label: m.feature_shift_paint(),
    hint: m.feature_shift_paint_hint(),
    group: 'Painting',
    on: true,
    start: () => startShiftPaint(),
  },
  {
    id: 'palette-progress',
    label: m.feature_palette_progress(),
    hint: m.feature_palette_progress_hint(),
    group: 'Painting',
    on: true,
    start: () => startPaintPaletteProgress(),
  },
  {
    id: 'event-erase',
    label: m.feature_event_erase(),
    group: 'Painting',
    on: true,
    start: () => startEventErase(),
  },
  {
    id: 'keyboard-shortcuts',
    label: m.shortcut_help_title(),
    group: 'Painting',
    on: true,
    start: () => installKeyboardShortcuts(),
  },
  {
    id: 'charge-countdown',
    label: m.feature_charge_countdown(),
    group: 'Charges',
    on: true,
    start: () => startChargeForecast(),
  },
  {
    id: 'level-calculator',
    label: m.feature_level_calculator(),
    group: 'Charges',
    on: true,
    start: () => startLevelCalculator(),
  },
] as const satisfies readonly Feature[]

export type FeatureId = (typeof FEATURES)[number]['id']

/** The features running now, and how to stop each. */
const running = new Map<FeatureId, Stop>()

/** Start or stop `feature` to match its switch. One that fails is warned about; the rest go on. */
const follow = (feature: (typeof FEATURES)[number]): void => {
  const on = featureOn(feature.id)
  const stop = running.get(feature.id)
  if (on === (stop !== undefined)) return
  try {
    if (stop !== undefined) {
      running.delete(feature.id)
      stop()
    } else running.set(feature.id, feature.start())
  } catch (error) {
    warn(`${feature.label} failed to ${on ? 'start' : 'stop'}`, String(error))
  }
}

/**
 * Read the painter's switches. Runs once, with the settings, before anything that asks
 * `featureOn`, such as presence deciding whether to connect.
 */
export const loadFeatures = (): void =>
  loadFeatureSwitches(
    new Map(FEATURES.map((feature) => [feature.id, feature.on])),
    new Map(
      FEATURES.flatMap((feature) => ('until' in feature ? [[feature.id, feature.until]] : [])),
    ),
  )

/**
 * Start every feature that is switched on, and follow its switch from now on. Runs once, when the
 * document has a body.
 */
export const startFeatures = (): void => {
  for (const feature of FEATURES) follow(feature)
  onFeatureChange(() => {
    for (const feature of FEATURES) follow(feature)
  })
}

/** The Features page: every feature under its group, with its switch. */
export const featureSettingsModel = (): readonly SettingsFeatureGroupModel[] =>
  GROUPS.map((group) => ({
    label: GROUP_LABELS[group](),
    features: FEATURES.filter((feature) => feature.group === group && !featureOver(feature.id)).map(
      (feature) => ({
        id: feature.id,
        label: feature.label,
        ...('hint' in feature ? { hint: feature.hint } : {}),
        on: featureOn(feature.id),
      }),
    ),
  }))

/** Whether `id` names a feature, as an id from the Settings page must before it is switched. */
export const isFeatureId = (id: string): id is FeatureId =>
  FEATURES.some((feature) => feature.id === id)
