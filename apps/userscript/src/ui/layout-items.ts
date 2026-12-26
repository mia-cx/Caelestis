import * as m from '@caelestis/i18n/messages'
import {
  emptyDocks,
  ITEM_SIZES,
  type ItemSize,
  type Layout,
  type StageLayout,
} from '@caelestis/shared'
import { isClaimModeActive } from '../claim-editor.js'
import type { FeatureId } from '../features.js'
import { EVENT_CONTROLS, eventRoot } from '../wplace-event.js'
import { LEVEL_CALCULATOR_ID } from './level-calculator.js'
import { panelToggle, panelToggleId } from './rail.js'
import type { RailControl } from './rail-button.js'

/**
 * The stages edit layout arranges: Wplace's map, the Caelestis panel with its rail, and Wplace's
 * profile menu with its dock at the menu's end.
 */
export type StageName = 'map' | 'panel' | 'profile'

/**
 * The controls and widgets edit layout arranges: Wplace's own on the map, matched by their English
 * labels or by structure, and Caelestis's, by id. A Wplace control that doesn't match (another
 * language, or one Caelestis doesn't know yet) is no layout item, and stays where Wplace puts it.
 */
export interface LayoutItem {
  readonly id: string
  readonly label: string
  readonly owner: 'wplace' | 'caelestis'
  readonly kind: 'control' | 'widget'
  /** The sizes it can take, and the one its owner draws it at. */
  readonly sizes: readonly ItemSize[]
  readonly size: ItemSize
  /** Selects the element the layout positions. */
  readonly box: string
  /** The shadow root `box` is looked up in, or null while it's not there. Without it, the page. */
  readonly within?: () => ShadowRoot | null
  /**
   * Part of a Wplace event, so it's often not on the page. The hidden tray offers it only while
   * Wplace shows it.
   */
  readonly passing?: true
  /** Selects the child that scales, where scaling the whole box would scale its popup too. */
  readonly scales?: string
  /**
   * Paint and the Caelestis button are always on screen. Items that can hide can also go on the
   * panel's rail, which hides them while the panel is closed, and Caelestis's into the profile
   * menu, which hides them while the menu is closed.
   */
  readonly hideable: boolean
  /** False for an item too wide for the panel's rail, which would leave the panel no room. */
  readonly fitsRail?: false
  /**
   * False when a click would end edit layout, as Paint's drawer does: in edit layout it still drags
   * and opens its size, but a click does nothing.
   */
  readonly pressable?: false
  /**
   * Selects what lifts above the panel while the item sits on the panel's rail: the dock its owner
   * keeps it in, which stacks below the panel.
   */
  readonly lift?: string
  /**
   * A control the layout itself puts on its stage, created once: in the panel's rail, or in our
   * rail container on the map. Other items stay where their owner mounts them.
   */
  readonly element?: () => RailControl
  /**
   * The feature it belongs to. Switched off in Settings, the item leaves the screen and the hidden
   * tray, and comes back where the layout keeps it when switched on again.
   */
  readonly feature?: FeatureId
  /**
   * Whether it does nothing without a server right now. Until the painter saves one, the item is
   * off the screen and out of the hidden tray, as with a feature switched off.
   */
  readonly needsServer?: () => boolean
}

/** Wplace's map stage. Its docks are this element's children; the paint drawer is one too. */
const STAGE = '.disable-pinch-zoom'

const byTooltip = (tooltip: string) =>
  `${STAGE} > :not(.game-floating-panel) button[data-tooltip="${tooltip}"]`

/**
 * Wplace's profile button is known by its level ring, as its tooltip and labels follow Wplace's
 * language. Its dropdown holds the profile menu. `:has()` can't nest, so each selector names the
 * ring itself.
 */
export const PROFILE_RING = '[role="button"] .level-fill'
export const PROFILE_BUTTON = '[role="button"]:has(.level-fill)'
export const PROFILE_DROPDOWN = `.dropdown:has(> ${PROFILE_RING})`

/** The Wplace dock that holds a match for `inner`. */
const dockHolding = (inner: string) => `${STAGE} > :not(.game-floating-panel):has(${inner})`

const wplace = (
  id: string,
  label: string,
  size: ItemSize,
  box = byTooltip(label),
  more: Partial<LayoutItem> = {},
): LayoutItem => ({
  id,
  label,
  owner: 'wplace',
  kind: 'control',
  sizes: ITEM_SIZES,
  size,
  box,
  hideable: true,
  lift: dockHolding(`button[data-tooltip="${label}"]`),
  ...more,
})

/**
 * A button of the Christmas event, matched by structure as its labels follow Wplace's language. The
 * default layout places none of them: until the painter does, each stays where Wplace draws it,
 * which on a phone is wider than the bottom dock. They stay off the panel's rail: raising one above
 * the panel would raise the event's whole layer, its snow and effects included.
 */
const event = (id: string, label: string, size: ItemSize, box: string): LayoutItem => ({
  id,
  label,
  owner: 'wplace',
  kind: 'control',
  sizes: ITEM_SIZES,
  size,
  box,
  within: eventRoot,
  passing: true,
  hideable: true,
  fitsRail: false,
})

const EVENT_ITEMS: readonly LayoutItem[] = [
  event('w-event-album', m.layout_event_album(), 'l', EVENT_CONTROLS.album),
  event('w-event-packs', m.layout_event_packs(), 'l', EVENT_CONTROLS.packs),
  event('w-event-challenges', m.layout_event_challenges(), 'l', EVENT_CONTROLS.challenges),
  event('w-event-help', m.layout_event_help(), 'm', EVENT_CONTROLS.help),
  event('w-event-village', m.layout_event_village(), 'l', EVENT_CONTROLS.village),
]

/** The event's button in the top-left dock: the only one there with a pixel-art icon. */
const EVENT_ICON = 'button > svg[viewBox="0 0 16 16"]'

const toggle = (
  id: string,
  label: string,
  name: Parameters<typeof panelToggle>[0],
  feature?: FeatureId,
  more: Partial<LayoutItem> = {},
): LayoutItem => ({
  id,
  label,
  owner: 'caelestis',
  kind: 'control',
  sizes: ITEM_SIZES,
  size: 'm',
  box: `#${panelToggleId(name)}`,
  hideable: true,
  element: () => panelToggle(name),
  ...(feature && { feature }),
  ...more,
})

export const LAYOUT_ITEMS: readonly LayoutItem[] = [
  wplace('w-info', 'Info', 's'),
  wplace('w-zoom-in', 'Zoom in', 's'),
  wplace('w-zoom-out', 'Zoom out', 's'),
  wplace(
    'w-event',
    m.layout_event(),
    's',
    `${STAGE} > .left-safe-2 > button:has(> svg[viewBox="0 0 16 16"])`,
    { passing: true, lift: dockHolding(EVENT_ICON) },
  ),
  ...EVENT_ITEMS,
  // Signed out only. It has no label, so it matches by place: the top-right dock's first button.
  wplace('w-login', 'Log in', 'm', `${STAGE} > .right-safe-2 > .flex-col > button.btn-primary`, {
    sizes: ['m'],
    lift: `${STAGE} > .right-safe-2`,
  }),
  // The dropdown moves as a whole so its panel stays under the button; only the button scales.
  wplace('w-profile', 'Profile', 'l', `${STAGE} ${PROFILE_DROPDOWN}`, {
    sizes: ['m', 'l'],
    scales: PROFILE_BUTTON,
    lift: dockHolding(PROFILE_RING),
  }),
  // Store carries its sale in its label, so it matches by prefix.
  wplace(
    'w-store',
    'Store',
    'm',
    `${STAGE} > :not(.game-floating-panel) button[data-tooltip^="Store"]`,
    { lift: dockHolding('button[data-tooltip^="Store"]') },
  ),
  wplace('w-leaderboard', 'Leaderboard', 'm'),
  wplace('w-search', 'Search', 'm'),
  wplace('w-alliance', 'Alliance', 'm'),
  wplace('w-overlays', 'Overlays', 'm'),
  wplace('w-settings', 'Settings', 'l'),
  wplace('w-favourites', 'Favorite places', 'l'),
  // The palette and paint drawer aren't items: they open above Paint wherever it is.
  wplace('w-paint', 'Paint', 'l', `${STAGE} button:has(> .paint-button-content)`, {
    hideable: false,
    pressable: false,
  }),
  wplace('w-welcome', 'What is Wplace?', 'l', `${STAGE} button:has(> .what-is-wplace-globe)`, {
    sizes: ['l'],
    lift: dockHolding('.what-is-wplace-globe'),
  }),
  {
    id: 'c-menu',
    label: 'Caelestis',
    owner: 'caelestis',
    kind: 'control',
    sizes: ITEM_SIZES,
    size: 'm',
    box: '#caelestis-rail-button',
    hideable: false,
  },
  {
    id: 'c-countdown',
    label: m.feature_charge_countdown(),
    owner: 'caelestis',
    kind: 'widget',
    sizes: ITEM_SIZES,
    size: 'm',
    box: '#caelestis-charge-forecast',
    hideable: true,
    lift: '#caelestis-charge-forecast',
    feature: 'charge-countdown',
  },
  {
    id: 'c-level',
    label: m.feature_level_calculator(),
    owner: 'caelestis',
    kind: 'widget',
    // At small size its text and goal field are too small to read and type in.
    sizes: ['m', 'l'],
    size: 'm',
    box: `#${LEVEL_CALCULATOR_ID}`,
    hideable: true,
    fitsRail: false,
    feature: 'level-calculator',
  },
  toggle('c-archive', m.layout_open_archive(), 'archive'),
  toggle('c-colour', m.feature_selected_colour(), 'colour', 'selected-colour'),
  toggle('c-markers', m.appearance_mismatch_markers(), 'markers', 'mismatch-markers'),
  toggle('c-target', m.appearance_target_markers(), 'target', 'target-markers'),
  toggle('c-overflow', m.appearance_overflow_markers(), 'overflow', 'overflow-markers'),
  toggle('c-painters', m.settings_page_painters(), 'painters', 'other-painters', {
    needsServer: () => true,
  }),
  // While the claim editor is open it's the way out, and capturing map art opens that without a server.
  toggle('c-claims', m.claim_bar_claims(), 'claims', 'claims', {
    needsServer: () => !isClaimModeActive(),
  }),
  toggle('c-tile-borders', m.settings_tile_borders(), 'tileBorders', 'tile-borders'),
  toggle('c-painted-art', m.layout_art_outside(), 'paintedArt', 'hide-painted-art'),
  toggle('c-measure', m.feature_measure(), 'measure', 'measure'),
  toggle('c-friends', m.friends_title(), 'friends', 'friends'),
  // It lists server templates only: servers alone keep the history an estimate comes from.
  toggle('c-finish-calendar', m.finish_calendar_label(), 'finishCalendar', 'finish-calendar', {
    needsServer: () => true,
  }),
  // Leaves the screen with its feature on 1 January 2027; saved layouts may keep it.
  toggle('c-challenges', m.event_challenges_title(), 'challenges', 'event-challenges'),
]

/** Whether a control can go in a group. Those always on screen can't, and nor can widgets. */
export const canBeGrouped = (item: LayoutItem): boolean => item.kind === 'control' && item.hideable

export const layoutItem = new Map(LAYOUT_ITEMS.map((item) => [item.id, item]))

/** Each item's own size, for the items a stage starts with. */
const sizesOf = (ids: readonly string[]): StageLayout['sizes'] =>
  Object.fromEntries(
    ids.flatMap((id) => {
      const item = layoutItem.get(id)
      return item === undefined ? [] : [[id, item.size]]
    }),
  )

const OWNER_DOCKS = {
  tl: [['w-info', 'w-zoom-in', 'w-zoom-out', 'w-event']],
  tr: [
    [
      'w-login',
      'w-profile',
      'w-store',
      'w-leaderboard',
      'w-search',
      'w-alliance',
      'w-overlays',
      'c-menu',
    ],
  ],
  bl: [['w-settings']],
  br: [['w-favourites']],
  b: [['w-paint', 'w-welcome'], ['c-countdown']],
}

/**
 * The map as Wplace draws it, with the Caelestis button under its rail and the countdown above
 * Paint, where Caelestis draws them. An item at its spot here keeps its owner's placement and
 * needs no rule of ours.
 */
export const OWNER_PLACEMENT: StageLayout = {
  docks: { ...emptyDocks(), ...OWNER_DOCKS },
  floating: {},
  hidden: [],
  sizes: sizesOf(Object.values(OWNER_DOCKS).flat(2)),
  groups: {},
}

/** The marker toggles, which start as one group. */
export const MARKER_TOGGLES = ['c-colour', 'c-markers', 'c-target', 'c-overflow']
const MARKER_GROUP = 'g-markers'

const MAP_DOCKS = {
  tl: [['w-info', 'w-zoom-in', 'w-zoom-out', 'w-event']],
  tr: [['w-profile', 'w-login', 'w-store', 'w-leaderboard', 'w-search', 'w-alliance']],
  r: [['c-measure', 'c-claims', 'c-painters', 'c-friends', 'c-finish-calendar', 'c-challenges']],
  l: [[MARKER_GROUP]],
  bl: [['w-settings', 'c-archive']],
  br: [['c-menu', 'w-favourites']],
  b: [['w-paint', 'w-welcome'], ['c-countdown']],
}

const RAIL = [['c-tile-borders', 'c-painted-art']]

/** The profile menu's end dock. */
const MENU = [['c-level']]

/**
 * The layout every painter starts with: Wplace's controls along the right edge, the Caelestis
 * button by Favourites, the marker toggles in a group on the left edge and Measure, Claims, Other painters,
 * Friends, the finish calendar and the Christmas challenges down the right, Tile borders and Art
 * outside templates on the panel's rail, the level calculator at the end of the profile menu, and
 * Overlays hidden.
 */
export const DEFAULT_LAYOUT: Layout<StageName> = {
  map: {
    docks: { ...emptyDocks(), ...MAP_DOCKS },
    floating: {},
    hidden: ['w-overlays'],
    sizes: {
      ...sizesOf(Object.values(MAP_DOCKS).flat(2)),
      'c-menu': 'l',
      'w-favourites': 'm',
      [MARKER_GROUP]: 'm',
      'c-painters': 'm',
      'c-claims': 'm',
      'c-measure': 'm',
      'c-friends': 'm',
      'c-finish-calendar': 'm',
      'c-challenges': 'm',
    },
    groups: { [MARKER_GROUP]: MARKER_TOGGLES },
  },
  panel: {
    docks: { ...emptyDocks(), rail: RAIL },
    floating: {},
    hidden: [],
    sizes: sizesOf(RAIL.flat()),
    groups: {},
  },
  profile: {
    docks: { ...emptyDocks(), menu: MENU },
    floating: {},
    hidden: [],
    sizes: sizesOf(MENU.flat()),
    groups: {},
  },
}
