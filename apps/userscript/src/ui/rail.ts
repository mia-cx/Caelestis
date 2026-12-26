import * as m from '@caelestis/i18n/messages'
import { type TemplateSurface, WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import type { RailControlModel } from '@caelestis/ui/elements'
import { onAlarmBadgeChange, unacknowledgedAlarmCount } from '../alarms.js'
import { type ActiveAllianceSurface, activeAllianceSurface } from '../alliance-surface.js'
import { ALLIANCE_PANEL_ID, ALLIANCE_RAIL_ID, PANEL_ID } from '../chrome-ids.js'
import {
  claimEditorHoldsWork,
  isCaptureModeActive,
  isClaimModeActive,
  onClaimEditorChange,
  stopClaimMode,
} from '../claim-editor.js'
import { claimAvailability, openClaimTool } from '../claims.js'
import { log } from '../debug.js'
import { featureOn, onFeatureChange } from '../feature-switches.js'
import type { FeatureId } from '../features.js'
import { getMap } from '../map-handle.js'
import { isMeasuring, onMeasureChange, stopMeasuring, toggleMeasuring } from '../measure.js'
import { onPresenceChange } from '../presence-client.js'
import {
  getState,
  getSurfaceAppearance,
  onlySelectedColourFor,
  onStateChange,
  setOnlySelectedColourFor,
  setState,
} from '../settings.js'
import { shortcutHint } from '../shortcuts.js'
import { isPaintOpen, onPaintSelectionChange } from '../wplace-paint.js'
import { toggleSurfaceAppearance } from './appearance.js'
import { positionChargeForecast } from './charge-forecast.js'
import { challengesOpen, onChallengesChange, toggleChallenges } from './event-challenges.js'
import {
  finishCalendarOpen,
  onFinishCalendarChange,
  toggleFinishCalendar,
} from './finish-calendar.js'
import { friendsMenuOpen, onFriendsMenuChange, toggleFriendsMenu } from './friends-menu.js'
import { EDGE, GAP, RAIL_BUTTON } from './metrics.js'
import { showToast } from './notification-host.js'
import { refreshOverlayMenu } from './overlay-menu.js'
import { allianceRailInlineEnd, allianceRailTop, type PanelScope } from './panel-scope.js'
import { mountRailButton, type RailControl, setRailModel, wearWplaceButton } from './rail-button.js'
import {
  findWplaceRail,
  onWplaceLayoutChange,
  wplaceFreeTop,
  wplaceRailGap,
} from './wplace-rail.js'

/**
 * Our rail beside Wplace's, and the alliance editor's rail beside its artboard.
 *
 * **Their rail is their own markup**, not a MapLibre control — `.maplibregl-ctrl-top-right` is
 * empty — and Svelte re-renders it at will. So our rail is our own container positioned against
 * theirs: anything we put inside theirs is on loan, anything we position against it is not.
 *
 * Every button is found by id rather than kept: the buttons are also the recovery path after the
 * page drops one, so each factory returns the one already in the document.
 */

/** What the rail asks of the panel its buttons open. */
interface RailPanel {
  readonly isOpen: (scope: PanelScope) => boolean
  readonly toggleWorld: () => void
  readonly toggleAlliance: (active: ActiveAllianceSurface) => void
  /** Inset the artboard for an open alliance drawer, before the rail lines up beside it. */
  readonly insetAllianceDrawer: (active: ActiveAllianceSurface) => void
}

const BUTTON_ID = 'caelestis-rail-button'
const COLOUR_MODE_ID = 'caelestis-colour-mode'
const MISMATCH_MODE_ID = 'caelestis-mismatch-mode'
const TARGET_MODE_ID = 'caelestis-target-mode'
const OVERFLOW_MODE_ID = 'caelestis-overflow-mode'
const PRESENCE_MODE_ID = 'caelestis-presence-mode'
const CLAIM_TOOL_ID = 'caelestis-claim-tool-mode'
const TILE_BORDERS_ID = 'caelestis-tile-borders-mode'
const PAINTED_ART_ID = 'caelestis-painted-art-mode'
const MEASURE_ID = 'caelestis-measure-mode'
const FRIENDS_ID = 'caelestis-friends-mode'
const FINISH_CALENDAR_ID = 'caelestis-finish-calendar-mode'
const CHALLENGES_ID = 'caelestis-challenges-mode'
const RAIL_ID = 'caelestis-rail'
const ALLIANCE_BUTTON_ID = 'caelestis-alliance-rail-button'
const ALLIANCE_COLOUR_MODE_ID = 'caelestis-alliance-colour-mode'
const ALLIANCE_MISMATCH_MODE_ID = 'caelestis-alliance-mismatch-mode'
const ALLIANCE_TARGET_MODE_ID = 'caelestis-alliance-target-mode'

/**
 * Named for the alliance it was built for. From Latin `caelum` — sky, heavens — so it carries
 * "shared" and "above everything" without having to say either.
 *
 * A proper noun rather than a functional label like the buttons around it, which is right for a
 * third-party addition: it should not read as another wplace feature. The tooltip carries the
 * explanation, since "Caelestis" alone teaches a first-time user nothing.
 */
const buttonTooltip = (): string => `${m.rail_panel_button()}${shortcutHint('toggle-panel')}`

let panel: RailPanel | null = null

const railControl = (id: string, doc: Document = document): RailControl | null =>
  doc.getElementById(id) as RailControl | null

/**
 * The panel rail's toggles, made once and kept while off the page: edit layout puts each on the
 * panel's rail, on the map, or nowhere while it's hidden or the panel is closed.
 */
const toggles = new Map<string, RailControl>()

const syncModel = (id: string, model: RailControlModel): void => {
  const button = toggles.get(id) ?? railControl(id)
  if (button !== null) setRailModel(button, model)
}

/** Open while its panel is: on the map, the button shows it as Wplace shows a pressed button. */
const panelButtonModel = (scope: PanelScope): RailControlModel => {
  const open = panel?.isOpen(scope) ?? false
  const badge = scope === 'world' ? unacknowledgedAlarmCount() : 0
  return {
    icon: 'logo',
    label: buttonTooltip(),
    pressed: open,
    expanded: open,
    controls: scope === 'alliance' ? ALLIANCE_PANEL_ID : PANEL_ID,
    ...(badge > 0 ? { badge } : {}),
  }
}

/**
 * Follow the colour wplace has selected, for every overlay on the current canvas.
 *
 * On the rail rather than only in the panel because it is toggled constantly while painting, and
 * opening a panel to reach it costs more than the mode saves. It says nothing while their drawer is
 * shut — there is no selected colour then — which the tooltip carries.
 */
const colourModel = (surface: TemplateSurface = WORLD_TEMPLATE_SURFACE): RailControlModel => {
  const on = onlySelectedColourFor(surface)
  const label = on ? m.rail_colour_on() : m.rail_colour_off()
  return {
    icon: 'selectedColour',
    label: `${isPaintOpen() ? label : m.rail_colour_drawer_closed({ label })}${shortcutHint('toggle-colour')}`,
    pressed: on,
  }
}

const mismatchModel = (): RailControlModel => {
  const on = getState().appearance.markMismatch
  const label = on ? m.rail_hide_global_mismatch() : m.rail_show_global_mismatch()
  return {
    icon: 'mismatchMarkers',
    label: `${label}${shortcutHint('toggle-markers')}`,
    pressed: on,
  }
}

const allianceMismatchModel = (surface: TemplateSurface): RailControlModel => {
  const on = getSurfaceAppearance(surface).markMismatch
  return {
    icon: 'mismatchMarkers',
    label: `${on ? m.rail_hide_canvas_mismatch() : m.rail_show_canvas_mismatch()}${shortcutHint('toggle-markers')}`,
    pressed: on,
  }
}

/** Pixels that still need the colour selected in Wplace. */
const targetModel = (surface: TemplateSurface = WORLD_TEMPLATE_SURFACE): RailControlModel => {
  const on = getSurfaceAppearance(surface).markSelectedColour
  const world = surface === WORLD_TEMPLATE_SURFACE
  const label = world
    ? on
      ? m.rail_hide_global_target()
      : m.rail_show_global_target()
    : on
      ? m.rail_hide_canvas_target()
      : m.rail_show_canvas_target()
  return {
    icon: 'targetMarkers',
    label: `${label}${shortcutHint('toggle-selected-colour-markers')}`,
    pressed: on,
  }
}

/** Drafts outside every template, or on a pixel that's already correct. */
const overflowModel = (): RailControlModel => {
  const on = getState().appearance.markOverflow
  return {
    icon: 'overflowMarkers',
    label: on ? m.rail_hide_global_overflow() : m.rail_show_global_overflow(),
    pressed: on,
  }
}

const presenceModel = (): RailControlModel => {
  const on = getState().showPresence
  return {
    icon: 'presence',
    label: `${on ? m.rail_hide_presence() : m.rail_show_presence()}${shortcutHint('toggle-presence')}`,
    pressed: on,
  }
}

const tileBordersModel = (): RailControlModel => {
  const on = getState().showTileBorders
  return {
    icon: 'tileBorders',
    label: on ? m.rail_hide_tile_borders() : m.rail_show_tile_borders(),
    pressed: on,
  }
}

const paintedArtModel = (): RailControlModel => {
  const on = getState().showPaintedArt
  return {
    icon: 'paintedArt',
    label: on ? m.rail_hide_painted_art() : m.rail_show_painted_art(),
    pressed: on,
  }
}

/**
 * Why Measure cannot turn on, or null. It shares the map's drag with the claim editor, so turning it
 * on closes the editor, which it must never do while that would lose work.
 */
const measureRefusal = (): string | null => {
  if (isMeasuring() || !claimEditorHoldsWork()) return null
  return isCaptureModeActive() ? m.rail_measure_capture_busy() : m.rail_measure_claim_busy()
}

const measureModel = (): RailControlModel => {
  const on = isMeasuring()
  const refusal = measureRefusal()
  return {
    icon: 'measure',
    label: on ? m.rail_measure_stop() : m.rail_measure(),
    pressed: on,
    ...(refusal === null
      ? {}
      : { title: m.rail_measure_refused({ reason: refusal }), disabled: true }),
  }
}

const claimModel = (): RailControlModel => {
  const active = isClaimModeActive()
  const capturing = isCaptureModeActive()
  const ready = claimAvailability().ready
  return {
    icon: 'claims',
    label: capturing
      ? m.rail_capture_leave()
      : active
        ? m.rail_claim_leave()
        : `${m.rail_claim()}${shortcutHint('claim-mode')}`,
    title:
      ready || active
        ? capturing
          ? m.rail_capture_leave_title()
          : active
            ? m.rail_claim_leave_title()
            : `${m.rail_claim_title()}${shortcutHint('claim-mode')}`
        : m.rail_claim_unavailable(),
    pressed: active,
    ...(ready || active ? {} : { disabled: true }),
  }
}

const syncColourMode = (): void => syncModel(COLOUR_MODE_ID, colourModel())
const syncMismatchMode = (): void => syncModel(MISMATCH_MODE_ID, mismatchModel())
const syncTargetMode = (): void => syncModel(TARGET_MODE_ID, targetModel())
const syncOverflowMode = (): void => syncModel(OVERFLOW_MODE_ID, overflowModel())
const syncPresenceMode = (): void => syncModel(PRESENCE_MODE_ID, presenceModel())
const syncClaimTool = (): void => syncModel(CLAIM_TOOL_ID, claimModel())
const syncTileBorders = (): void => syncModel(TILE_BORDERS_ID, tileBordersModel())
const syncPaintedArt = (): void => syncModel(PAINTED_ART_ID, paintedArtModel())
const syncMeasure = (): void => syncModel(MEASURE_ID, measureModel())
const syncFriends = (): void => syncModel(FRIENDS_ID, friendsModel())

const friendsModel = (): RailControlModel => {
  const open = friendsMenuOpen()
  return {
    icon: 'friends',
    label: m.friends_title(),
    pressed: open,
    expanded: open,
    popup: 'dialog',
  }
}

const syncFinishCalendar = (): void => syncModel(FINISH_CALENDAR_ID, finishCalendarModel())

const finishCalendarModel = (): RailControlModel => {
  const open = finishCalendarOpen()
  return {
    icon: 'calendar',
    label: m.finish_calendar_label(),
    pressed: open,
    expanded: open,
    popup: 'dialog',
  }
}

const syncChallenges = (): void => syncModel(CHALLENGES_ID, challengesModel())

const challengesModel = (): RailControlModel => {
  const open = challengesOpen()
  return {
    icon: 'challenges',
    label: m.event_challenges_title(),
    pressed: open,
    expanded: open,
    popup: 'dialog',
  }
}

/** Show the panel buttons' open state and the panel shortcut's current key. */
export const syncPanelButtons = (): void => {
  syncModel(BUTTON_ID, panelButtonModel('world'))
  syncModel(ALLIANCE_BUTTON_ID, panelButtonModel('alliance'))
}

const syncAllianceModes = (active = activeAllianceSurface()): void => {
  if (active === null) return
  syncModel(ALLIANCE_COLOUR_MODE_ID, colourModel(active.surface))
  syncModel(ALLIANCE_MISMATCH_MODE_ID, allianceMismatchModel(active.surface))
  syncModel(ALLIANCE_TARGET_MODE_ID, targetModel(active.surface))
}

/**
 * The button that opens the world panel, dressed as a Wplace map button. It never hides, and the
 * panel opens on its side.
 */
export const worldPanelButton = (): RailControl => {
  const existing = railControl(BUTTON_ID)
  if (existing !== null) return existing
  const button = mountRailButton({
    id: BUTTON_ID,
    model: panelButtonModel('world'),
    activate: () => panel?.toggleWorld(),
  })
  wearWplaceButton(button, 'map')
  return button
}

/** Wplace leaves the original coordinates in its URL after a pan. Keep the rest of the
 * query, including the moment or replay that brought the painter here. */
const openArchive = (): void => {
  const url = new URL('https://wplace.caelest.is/')
  url.search = location.search
  const map = getMap()
  if (map?.getCanvas().isConnected) {
    const { lat, lng } = map.getCenter()
    // MapLibre lets a painter pan into a neighbouring copy of the world.
    const wrapped = lng - 360 * Math.floor((lng + 180) / 360)
    const view = {
      lat: Number(lat.toFixed(7)),
      lng: Number(wrapped.toFixed(7)),
      zoom: Number(map.getZoom().toFixed(2)),
    }
    for (const [key, value] of Object.entries(view)) {
      const current = url.searchParams.get(key)
      if (!current || Number(current) !== value) url.searchParams.set(key, String(value))
    }
  }
  location.assign(url.href)
}

const TOGGLES = {
  archive: {
    id: 'caelestis-archive',
    model: (): RailControlModel => ({ icon: 'archive', label: m.layout_open_archive() }),
    activate: openArchive,
  },
  colour: {
    id: COLOUR_MODE_ID,
    model: () => colourModel(),
    activate: () => {
      setOnlySelectedColourFor(
        WORLD_TEMPLATE_SURFACE,
        !onlySelectedColourFor(WORLD_TEMPLATE_SURFACE),
      )
      syncColourMode()
    },
  },
  markers: {
    id: MISMATCH_MODE_ID,
    model: mismatchModel,
    activate: () => {
      toggleSurfaceAppearance(WORLD_TEMPLATE_SURFACE, 'markMismatch')
      syncMismatchMode()
    },
  },
  target: {
    id: TARGET_MODE_ID,
    model: () => targetModel(),
    activate: () => {
      toggleSurfaceAppearance(WORLD_TEMPLATE_SURFACE, 'markSelectedColour')
      syncTargetMode()
    },
  },
  overflow: {
    id: OVERFLOW_MODE_ID,
    model: overflowModel,
    activate: () => {
      toggleSurfaceAppearance(WORLD_TEMPLATE_SURFACE, 'markOverflow')
      syncOverflowMode()
    },
  },
  painters: {
    id: PRESENCE_MODE_ID,
    model: presenceModel,
    activate: () => {
      setState({ showPresence: !getState().showPresence })
      syncPresenceMode()
    },
  },
  claims: {
    id: CLAIM_TOOL_ID,
    model: claimModel,
    activate: () => {
      if (isClaimModeActive()) stopClaimMode()
      else openClaimTool()
      syncClaimTool()
    },
  },
  tileBorders: {
    id: TILE_BORDERS_ID,
    model: tileBordersModel,
    activate: () => {
      setState({ showTileBorders: !getState().showTileBorders })
      syncTileBorders()
    },
  },
  paintedArt: {
    id: PAINTED_ART_ID,
    model: paintedArtModel,
    activate: () => {
      setState({ showPaintedArt: !getState().showPaintedArt })
      syncPaintedArt()
    },
  },
  measure: {
    id: MEASURE_ID,
    model: measureModel,
    activate: () => {
      const refusal = measureRefusal()
      if (refusal !== null) {
        showToast(refusal, 'error')
        return
      }
      // Both draw on the map with the same drag, so only one is on at a time.
      if (isClaimModeActive()) stopClaimMode()
      toggleMeasuring()
    },
  },
  friends: {
    id: FRIENDS_ID,
    model: friendsModel,
    activate: () => toggleFriendsMenu(panelToggle('friends')),
  },
  finishCalendar: {
    id: FINISH_CALENDAR_ID,
    model: finishCalendarModel,
    activate: () => toggleFinishCalendar(panelToggle('finishCalendar')),
  },
  challenges: {
    id: CHALLENGES_ID,
    model: challengesModel,
    activate: () => toggleChallenges(panelToggle('challenges')),
  },
} as const

/**
 * One of the buttons the layout places: the archive, colour mode, mismatch, target and overflow markers, other
 * painters, claims, tile borders, art outside templates, the measure tool, the friends menu, the
 * finish calendar and the Christmas event's challenges.
 * Always the same element, wherever the layout puts it, so it keeps its state.
 */
export const panelToggleId = (name: keyof typeof TOGGLES): string => TOGGLES[name].id

export const panelToggle = (name: keyof typeof TOGGLES): RailControl => {
  const { id, model, activate } = TOGGLES[name]
  const existing = toggles.get(id)
  if (existing !== undefined) return existing
  const button = mountRailButton({ id, model: model(), activate })
  toggles.set(id, button)
  return button
}

/** Wplace's rail spacing, last measured; kept while their rail is gone, as in the paint drawer. */
let railGap = GAP

/**
 * Our own rail, beneath wplace's when they have one and in its place when they do not.
 *
 * Not appended *into* their rail: that would look native and disappear with it, and it disappears
 * exactly when the paint drawer opens, which is when these controls are most wanted. Owning the
 * container decouples the two. Panel toggles a layout moves onto the map live here too, each placed
 * by its own layout rule.
 */
export const railContainer = (): HTMLElement => {
  const existing = document.getElementById(RAIL_ID)
  if (existing !== null) return existing
  const el = document.createElement('div')
  el.id = RAIL_ID
  Object.assign(el.style, {
    position: 'fixed',
    zIndex: '30',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
  })
  document.body.appendChild(el)
  return el
}

/** Write `top`/`right` only when they change, so an unmoved rail leaves layout clean. */
const setFixedOffset = (el: HTMLElement, top: number, right: number): void => {
  const topPx = `${top}px`
  const rightPx = `${right}px`
  if (el.style.top !== topPx) el.style.top = topPx
  if (el.style.right !== rightPx) el.style.right = rightPx
}

/**
 * Keep the Caelestis button under Wplace's rail, and following it when it moves. That is its spot
 * in the default layout; a layout that moves it places it with a rule over this.
 *
 * Read from their rail's own box rather than from a copy of their Tailwind offsets: they own that
 * layout and are free to change it. The fallback is the paint-drawer case, where their rail is
 * gone and only the Store button, when they show it while painting, is left in the corner.
 */
export const positionRail = (): void => {
  const rail = railContainer()
  // Every read comes before the first write, so measuring never forces a second layout.
  const theirRail = findWplaceRail()
  railGap = (theirRail === null ? null : wplaceRailGap(theirRail)) ?? railGap
  const gap = railGap
  const theirs = theirRail?.getBoundingClientRect()
  const beside = theirs !== undefined && theirs.width > 0
  // Fixed-position offsets use the layout viewport, which excludes the page scrollbar.
  const viewportWidth = document.documentElement.clientWidth
  const right = beside ? viewportWidth - theirs.right : EDGE
  const columnRight = viewportWidth - right
  const top = wplaceFreeTop(
    { left: columnRight - RAIL_BUTTON, right: columnRight },
    beside ? theirs.bottom + gap : EDGE,
    gap,
  )
  setFixedOffset(rail, top, right)
  const button = worldPanelButton()
  if (button.parentElement !== rail) rail.append(button)
}

let allianceRailObserver: MutationObserver | null = null

/** Line the alliance rail up with Wplace's fullscreen actions, beside an open drawer. */
export const positionAllianceRail = (active: ActiveAllianceSurface): void => {
  const wrapper = active.stage.ownerDocument.getElementById(ALLIANCE_RAIL_ID)
  if (wrapper === null) return
  const parent = wrapper.parentElement
  if (parent === null) return
  panel?.insetAllianceDrawer(active)
  wrapper.style.top = `${active.stage.offsetTop + allianceRailTop(active.stage, GAP, GAP)}px`
  wrapper.style.right = `${allianceRailInlineEnd(active.stage, parent, GAP)}px`
}

/** Take the alliance rail off the page, with the observer that kept it in place. */
export const unmountAllianceRail = (): void => {
  allianceRailObserver?.disconnect()
  allianceRailObserver = null
  document.getElementById(ALLIANCE_RAIL_ID)?.remove()
}

/**
 * The alliance editor's rail: its drawer button and that canvas's colour, mismatch and target
 * switches. Overflow markers mark drafts on Wplace's map, which the editor's canvas never has.
 */
export const mountAllianceRail = (active: ActiveAllianceSurface): void => {
  unmountAllianceRail()
  const doc = active.stage.ownerDocument
  const wrapper = doc.createElement('div')
  wrapper.id = ALLIANCE_RAIL_ID
  Object.assign(wrapper.style, {
    position: 'absolute',
    zIndex: '40',
    display: 'flex',
    flexDirection: 'column',
    gap: `${GAP}px`,
  } satisfies Partial<CSSStyleDeclaration>)
  // Each of the canvas's switches, while its feature is on.
  const allianceSwitches: readonly (readonly [FeatureId, () => RailControl])[] = [
    [
      'selected-colour',
      () =>
        railControl(ALLIANCE_COLOUR_MODE_ID) ??
        mountRailButton({
          id: ALLIANCE_COLOUR_MODE_ID,
          model: colourModel(active.surface),
          activate: () =>
            setOnlySelectedColourFor(active.surface, !onlySelectedColourFor(active.surface)),
        }),
    ],
    [
      'mismatch-markers',
      () =>
        railControl(ALLIANCE_MISMATCH_MODE_ID) ??
        mountRailButton({
          id: ALLIANCE_MISMATCH_MODE_ID,
          model: allianceMismatchModel(active.surface),
          activate: () => toggleSurfaceAppearance(active.surface, 'markMismatch'),
        }),
    ],
    [
      'target-markers',
      () =>
        railControl(ALLIANCE_TARGET_MODE_ID) ??
        mountRailButton({
          id: ALLIANCE_TARGET_MODE_ID,
          model: targetModel(active.surface),
          activate: () => toggleSurfaceAppearance(active.surface, 'markSelectedColour'),
        }),
    ],
  ]
  wrapper.append(
    railControl(ALLIANCE_BUTTON_ID, doc) ??
      mountRailButton({
        id: ALLIANCE_BUTTON_ID,
        document: doc,
        model: panelButtonModel('alliance'),
        activate: () => panel?.toggleAlliance(active),
        isolatePointerDown: true,
      }),
    ...allianceSwitches.filter(([feature]) => featureOn(feature)).map(([, control]) => control()),
  )
  ;(active.stage.parentElement ?? active.stage).appendChild(wrapper)
  positionAllianceRail(active)
  syncAllianceModes(active)
  const realm = doc.defaultView
  if (realm === null) return
  realm.requestAnimationFrame(() => refreshOverlayMenu())
  allianceRailObserver = new realm.MutationObserver(() => positionAllianceRail(active))
  const viewportAttributes = { attributes: true, attributeFilter: ['class', 'style'] }
  allianceRailObserver.observe(active.frame, viewportAttributes)
  allianceRailObserver.observe(active.stage, viewportAttributes)
}

/**
 * Put our rail beside Wplace's and keep every button's state current. The rail is rendered by
 * Wplace's own Svelte app, which is free to re-render at any moment; the layout listener only
 * notices *their* rail moving or vanishing, and `positionRail` also puts every button of ours back
 * in its slot.
 */
export const installRail = (owner: RailPanel): void => {
  panel = owner
  positionRail()
  syncPanelButtons()
  onAlarmBadgeChange(syncPanelButtons)
  syncColourMode()
  syncMismatchMode()
  syncTargetMode()
  syncOverflowMode()
  syncPresenceMode()
  syncClaimTool()
  syncTileBorders()
  syncPaintedArt()
  syncMeasure()
  onMeasureChange(syncMeasure)
  syncFriends()
  onFriendsMenuChange(syncFriends)
  syncFinishCalendar()
  onFinishCalendarChange(syncFinishCalendar)
  syncChallenges()
  onChallengesChange(syncChallenges)
  onClaimEditorChange(syncClaimTool)
  onClaimEditorChange(() => {
    if (isClaimModeActive()) stopMeasuring()
    syncMeasure()
  })
  onPresenceChange(syncClaimTool)
  onStateChange(syncMismatchMode)
  onStateChange(syncTargetMode)
  onStateChange(syncOverflowMode)
  onStateChange(syncPresenceMode)
  onStateChange(syncClaimTool)
  onStateChange(syncTileBorders)
  onStateChange(syncPaintedArt)
  onStateChange(syncColourMode)
  onStateChange(() => syncAllianceModes())
  // Opening wplace's paint drawer changes what the colour switches say without changing any state.
  onPaintSelectionChange(() => {
    syncColourMode()
    syncAllianceModes()
  })
  positionChargeForecast()
  onWplaceLayoutChange(() => {
    positionRail()
    positionChargeForecast()
  })
  // The alliance editor's switches follow their features; the map's are layout items.
  onFeatureChange(() => {
    const active = activeAllianceSurface()
    if (active !== null) mountAllianceRail(active)
  })
  log('rail installed beside wplace’s')
}
