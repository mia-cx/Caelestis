import * as m from '@caelestis/i18n/messages'
import {
  sameTemplateSurface,
  type TemplateSurface,
  WORLD_TEMPLATE_SURFACE,
} from '@caelestis/shared'
import type {
  CaelestisElement,
  PanelIntent,
  PanelModel,
  SettingsIntent,
} from '@caelestis/ui/elements'
import {
  cancelSurfaceClose,
  closeSurface,
  openSurface,
  surfaceCloseDurationMs,
} from '@caelestis/ui/motion'
import { acknowledgeVisibleAlarms, setAlarmPresenter } from '../alarms.js'
import { onAllianceManifestChange } from '../alliance-server-sync.js'
import {
  type ActiveAllianceSurface,
  activeAllianceSurface,
  currentSurface,
  onActiveAllianceSurfaceChange,
} from '../alliance-surface.js'
import { cancelTreeActionSetup } from '../application/tree-presentation.js'
import { onServerSnapshot, type ServerSnapshotResult } from '../application/tree-server-state.js'
import { onOtherBuildChange } from '../build-transfer.js'
import { onCanvasWrite } from '../canvas-write.js'
import { ALLIANCE_PANEL_ID, PANEL_ID } from '../chrome-ids.js'
import { isClaimModeActive, onClaimEditorChange } from '../claim-editor.js'
import { openClaimTool } from '../claims.js'
import { log } from '../debug.js'
import { onFeatureChange } from '../feature-switches.js'
import { frameQueue } from '../frame-queue.js'
import {
  canvasWritesTouchArtboard,
  onArtboardPixelsChange,
  onHeadquartersTilesChange,
} from '../gl/artboard-pixels.js'
import { onViewChange, redraw, viewportCentre } from '../map-view.js'
import { onPresenceChange } from '../presence-client.js'
import { measureProfile, recordProfileCounter } from '../profile.js'
import { onServerAlarmChange } from '../server-alarms.js'
import { admittedManifest, primeFromCache } from '../server-manifests.js'
import { onServerStatusChange } from '../server-status.js'
import {
  getState,
  onStateChange,
  type ServerConnection,
  type State,
  setState,
} from '../settings.js'
import { onStoredValueChange } from '../stored-values.js'
import { onLocalChange } from '../templates/catalog.js'
import { pixelAccounting } from '../templates/mismatch.js'
import { onOfficialOverlaysChange } from '../templates/official-overlays.js'
import { ensureLocalTags } from '../templates/tags.js'
import { reloadTiles } from '../tile-pixels.js'
import { serverTemplateTreeKey } from '../tree-keys.js'
import { refreshAccount } from '../wplace-account.js'
import { isPaintOpen, onPaintSelectionChange } from '../wplace-paint.js'
import { onWplacePatchChange } from '../wplace-switches.js'
import {
  handleAppearanceIntent,
  surfaceAppearanceModel,
  surfaceAppearanceStore,
} from './appearance.js'
import { positionChargeForecast } from './charge-forecast.js'
import { closeChallenges } from './event-challenges.js'
import { showGuide } from './guide.js'
import { followPanel, isEditingLayout, onEditLayoutChange, openEditLayout } from './layout.js'
import { CLEAR_OF_RAIL, EDGE, GAP, PANEL_LAYER, RAIL_BUTTON } from './metrics.js'
import { mountNotificationsIn, showToast, syncToastPlacement } from './notification-host.js'
import { glideOverlayControls, invalidateOverlayControlsEdge } from './overlay-menu.js'
import {
  AllianceDrawerInset,
  type PanelScope,
  PanelSessions,
  type PanelView,
  panelTitle,
} from './panel-scope.js'
import { banRow, clearClaim, flyToClaim, flyToPainter, unbanRow } from './presence-actions.js'
import {
  installRail,
  mountAllianceRail,
  positionAllianceRail,
  positionRail,
  syncPanelButtons,
  unmountAllianceRail,
  worldPanelButton,
} from './rail.js'
import { mountRailButton, type RailControl } from './rail-button.js'
import {
  handleSettingsIntent,
  onSettingsViewChange,
  openServersAskingForToken,
  setSettingsVisible,
  settingsModel,
} from './settings-controller.js'
import { onTemplateStudioChange } from './template-studio.js'
import { applyWplaceTheme } from './theme.js'
import {
  buildTreeView,
  clearTreeView,
  focusedTreeKey,
  handleTreeIntent,
  hasTreeView,
  installTreeView,
  markClaimedTreeStale,
  presenceField,
  refreshTreeViewProgress,
  setShowOtherClaims,
  treeViewModel,
  treeViewPresents,
} from './tree-view.js'
import { isTreeDragActive } from './tree-view-state.js'
import { retryTemplateClaims } from './work.js'

/**
 * The panel our rail button opens: the world sidebar, or a drawer beside an alliance artboard.
 * This module mounts and opens it and redraws its current view; the views' models and intents
 * live in tree-view, settings-controller and appearance.
 *
 * **wplace ships DaisyUI**, with `data-theme="custom-winter"` on `<html>`. Borrowing their
 * component classes means our surfaces inherit their theme tokens, including any theme they add
 * later. **But borrow components, never invent utilities.** Tailwind ships only the classes a
 * site actually uses, so a utility wplace has no use for is simply absent from their stylesheet,
 * and an element relying on one silently renders without it. So **layout is inline styles**, which
 * cannot evaporate.
 *
 * The sidebar keeps the map interactive. Its popout opens the same menu in a modal for wider
 * template browsing, with grid mode available there. Canvas actions return to the sidebar.
 */

/** Phone widths, where the panel takes the whole screen and claiming closes it. */
const PHONE = '(max-width: 40rem)'

/** On a phone the world panel fills the screen: there is no room beside a rail for it. */
const fillsScreen = (): boolean =>
  panelSessions.scope() === 'world' && window.matchMedia(PHONE).matches

/**
 * On a phone, edit layout leaves only the panel's rail on screen: the whole panel would lie over the
 * map's docks, and there is no room beside it.
 */
const railOnly = (): boolean => fillsScreen() && isEditingLayout()
/** The rail with its own padding. */
const RAIL_ONLY_WIDTH = RAIL_BUTTON + 2 * EDGE

const maximumPanelWidth = (): number =>
  fillsScreen()
    ? document.documentElement.clientWidth
    : Math.min(720, Math.max(0, document.documentElement.clientWidth - 96))
const minimumPanelWidth = (): number => Math.min(260, maximumPanelWidth())
const panelWidthForViewport = (wanted: number): number =>
  fillsScreen()
    ? maximumPanelWidth()
    : Math.min(maximumPanelWidth(), Math.max(minimumPanelWidth(), wanted))

const panelSessions = new PanelSessions()
let panelSurface: TemplateSurface = WORLD_TEMPLATE_SURFACE
let panelHost: HTMLElement | null = null
let allianceStage: HTMLElement | null = null
const allianceDrawerInset = new AllianceDrawerInset()

const currentView = (): PanelView => panelSessions.view()
const panelOpen = (): boolean => panelSessions.isOpen()
const currentPanelId = (): string =>
  panelSessions.scope() === 'alliance' ? ALLIANCE_PANEL_ID : PANEL_ID
type PanelHost = CaelestisElement<'caelestis-panel'>

const currentPanel = (): PanelHost | null =>
  document.getElementById(currentPanelId()) as PanelHost | null
/** Settings belong to the whole tab, so only the world panel shows them. */
const showsSettings = (): boolean => panelSurface.kind === 'world'

/**
 * The world panel floats just inside the rail its button is in, and carries a rail of its own.
 * The alliance drawer still floats inside its editor.
 */
const hasOwnRail = (): boolean => panelSessions.scope() === 'world'

type PanelSide = NonNullable<PanelModel['side']>

/** The side the world panel opens on: the side its button was on when it opened. */
let panelSide: PanelSide = 'right'
const sideOfPanelButton = (): PanelSide => {
  const button = worldPanelButton().getBoundingClientRect()
  return button.left + button.width / 2 < document.documentElement.clientWidth / 2
    ? 'left'
    : 'right'
}

/** How far the world panel sits from its screen edge: clear of the rail its button is in. */
const insetFromScreenEdge = (): number => {
  const button = worldPanelButton().getBoundingClientRect()
  if (button.width === 0) return CLEAR_OF_RAIL
  const viewport = document.documentElement.clientWidth
  return (panelSide === 'right' ? viewport - button.left : button.right) + GAP
}

/** Float the world panel beside its rail, or fill the screen on a phone: see `railOnly` for editing. */
const placeWorldPanel = (panel: PanelHost): void => {
  const away = panelSide === 'right' ? 'left' : 'right'
  if (railOnly()) {
    // Between the docks on both sides; the layout sets how far down, as that depends on the docks.
    const x = `calc(50% - ${RAIL_ONLY_WIDTH / 2}px)`
    Object.assign(panel.style, { bottom: 'auto', [panelSide]: x })
    panel.style[away] = 'auto'
    panel.style.setProperty('--pane-inset', x)
    panel.style.setProperty('--panel-radius', 'var(--caelestis-radius)')
    return
  }
  const full = fillsScreen()
  const inset = full ? 0 : insetFromScreenEdge()
  Object.assign(panel.style, {
    top: full ? '0' : `${EDGE}px`,
    bottom: full ? '0' : `${EDGE}px`,
    [panelSide]: `${inset}px`,
    [away]: full ? '0' : 'auto',
  })
  // The slide must clear the host's offset to leave the viewport entirely.
  panel.style.setProperty('--pane-inset', `${inset}px`)
  panel.style.setProperty('--panel-radius', full ? '0' : 'var(--caelestis-radius)')
}

/** Whether the menu is popped out into a window, where Settings and Appearance open beside the tree. */
let poppedOut = false
/** Whether the template tree is on screen, alone or beside Settings or Appearance. */
const treeShown = (): boolean => currentView() === 'tree' || poppedOut

/** Appearance and Settings, at the foot of the panel's rail. */
const RAIL_VIEWS = [
  {
    view: 'appearance',
    id: 'caelestis-panel-appearance',
    icon: 'tune',
    label: m.panel_appearance(),
  },
  { view: 'settings', id: 'caelestis-panel-settings', icon: 'settings', label: m.panel_settings() },
] as const

const railViewModel = ({ view, icon, label }: (typeof RAIL_VIEWS)[number]) => ({
  icon,
  label,
  pressed: currentView() === view,
})

/** Show which of the rail's views is open. */
const syncRailViews = (): void => {
  for (const entry of RAIL_VIEWS) {
    const button = document.getElementById(entry.id) as RailControl | null
    if (button !== null) button.model = railViewModel(entry)
  }
}

const EDIT_LAYOUT_ID = 'caelestis-panel-edit-layout'
/** How Edit layout's button looks, for the guide to show the same one. */
export const EDIT_LAYOUT = { icon: 'layout', label: m.layout_edit() } as const

/**
 * Edit layout keeps the panel open, docked, with its rail as one more dock. It sits at the rail's
 * foot, outside every layout, so it can't be moved or hidden away.
 */
const editLayoutButton = (): RailControl =>
  (document.getElementById(EDIT_LAYOUT_ID) as RailControl | null) ??
  mountRailButton({
    id: EDIT_LAYOUT_ID,
    model: EDIT_LAYOUT,
    activate: () => {
      if (isPaintOpen()) {
        showToast(m.panel_close_paint_drawer(), 'warning')
        return
      }
      openEditLayout()
    },
  })

/**
 * Put the panel's view buttons and Edit layout at its rail's foot, reusing the ones already
 * mounted. The layout fills the rest of the rail.
 */
const mountPanelRail = (panel: PanelHost): void => {
  const editLayout = editLayoutButton()
  editLayout.slot = 'rail-end'
  panel.append(editLayout)
  for (const entry of RAIL_VIEWS) {
    const button =
      (document.getElementById(entry.id) as RailControl | null) ??
      mountRailButton({
        id: entry.id,
        model: railViewModel(entry),
        activate: () => showView(currentView() === entry.view ? 'tree' : entry.view),
      })
    button.slot = 'rail-end'
    panel.append(button)
  }
}

/** The panel's laid-out width; a freshly connected element has no box yet, so its model's. */
const currentPanelWidth = (panel: PanelHost): number =>
  panel.getBoundingClientRect().width || panel.model.width

const panelModel = (width = panelWidthForViewport(getState().panelWidth)): PanelModel => ({
  view: currentView(),
  title: panelTitle(panelSurface),
  showSettings: showsSettings(),
  ...(hasOwnRail()
    ? { side: panelSide, rail: true, editingLayout: isEditingLayout(), railOnly: railOnly() }
    : {}),
  width: railOnly() ? RAIL_ONLY_WIDTH : width,
  minWidth: minimumPanelWidth(),
  maxWidth: maximumPanelWidth(),
  ...(treeShown() ? treeViewModel() : {}),
  ...(currentView() === 'appearance' ? { appearance: surfaceAppearanceModel(panelSurface) } : {}),
  ...(currentView() === 'settings' && showsSettings() ? { settings: settingsModel() } : {}),
})

/** Whether the painter can see the world's templates, which `railOnly` leaves out. */
const worldTreeOnScreen = (): boolean => panelSessions.isWorldTreeVisible() && !railOnly()

const notifyWorldTreeVisible = (): void => {
  if (worldTreeOnScreen()) acknowledgeVisibleAlarms()
}

const syncSettingsVisible = (): void =>
  setSettingsVisible(panelOpen() && currentView() === 'settings')

let owedRefresh = false
const heldPanelPointers = new Set<number>()

/**
 * Redraw whatever the panel is showing when the state changes underneath it.
 *
 * **Every view, not only the tree.** A keybind is a change from outside the panel by definition,
 * so pressing `W` would otherwise move the markers and leave the switch that claims to control them
 * reading the opposite.
 *
 * Skipped mid-gesture. A rename is an open text field, a drag is a row in flight, and a slider is
 * held under the pointer; replacing any of those takes the thing away from the hand using it. The
 * colour picker counts even though it is not in the panel — it is anchored to a swatch that is, so
 * rebuilding would detach it from its own anchor. Its close callback requests the deferred redraw.
 */
const refreshView = (): void => {
  markClaimedTreeStale()
  redrawView()
}

/** Whether a state change only expanded or collapsed rows; `setState` keeps other fields' identity. */
const onlyExpansionChanged = (previous: State, next: State): boolean =>
  previous.collapsed !== next.collapsed &&
  (Object.keys(next) as (keyof State)[]).every(
    (key) => key === 'collapsed' || previous[key] === next[key],
  )

/** Whether a colour picker in the panel's appearance view is open, as the view last reported. */
let colourPickerOpen = false

/** `refreshView` for a change the claimed list cannot see, so its cached build survives. */
const redrawView = (): void => {
  if (!panelOpen()) return
  const root = document.getElementById(currentPanelId())
  if (root === null) return
  const held =
    colourPickerOpen ||
    isTreeDragActive() ||
    heldPanelPointers.size > 0 ||
    (root.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement)
  if (held) {
    owedRefresh = true
    return
  }
  owedRefresh = false
  showView(currentView())
}

/**
 * Pay back a redraw that was declined while something was being held. Deferred by a tick because
 * every event that calls it fires *before* the thing it announces has finished letting go.
 */
const repayRefresh = (): void => {
  if (!owedRefresh) return
  setTimeout(refreshView, 0)
}

const refreshSettings = (): void => {
  if (panelOpen() && currentView() === 'settings') showView('settings')
}

/** Rebuild the main tree only, for inputs the claimed list ignores, such as the search query. */
const renderTree = (): void => {
  if (!panelOpen() || !treeShown()) return
  const panel = currentPanel()
  if (panel === null) return
  buildTreeView()
  panel.model = panelModel(currentPanelWidth(panel))
  notifyWorldTreeVisible()
}

/** Rebuild both trees: whichever is on screen, whatever closure asks. */
const rerenderTree = (): void => {
  markClaimedTreeStale()
  renderTree()
}

let manifestTreeRefreshQueued = false
const queueManifestTreeRefresh = (): void => {
  if (manifestTreeRefreshQueued) return
  manifestTreeRefreshQueued = true
  queueMicrotask(() => {
    manifestTreeRefreshQueued = false
    if (!panelOpen() || !treeShown()) return
    if (isTreeDragActive()) {
      owedRefresh = true
      return
    }
    rerenderTree()
  })
}

/** The work revision last admitted per server URL, so a claims-only change still redraws. */
const admittedWorkRevisions = new Map<string, number | undefined>()

const followServerSnapshot = (server: ServerConnection, result: ServerSnapshotResult): void => {
  if (result.status !== 'admitted') return
  // Claiming a template bumps only the manifest's work revision; its rows compare unchanged.
  const revision = admittedManifest(server)?.workRevision
  const claimsChanged = admittedWorkRevisions.get(server.url) !== revision
  admittedWorkRevisions.set(server.url, revision)
  if (result.changed || claimsChanged) queueManifestTreeRefresh()
}

/** Follow a presence message by replacing only the Painters drawer; the trees do not read it. */
const refreshPresenceDrawer = (): void => {
  if (!panelOpen() || !treeShown()) return
  const panel = currentPanel()
  const drawers = panel?.model.drawers
  if (panel == null || drawers === undefined) return
  const { presence: _previous, ...rest } = drawers
  panel.model = { ...panel.model, drawers: { ...rest, ...presenceField() } }
}

/** Follow a pixel-progress change by updating row progress in both trees, keeping their rows. */
const refreshTreeProgress = (): void => {
  if (!panelOpen() || !treeShown() || !hasTreeView()) return
  const panel = currentPanel()
  if (panel === null) return
  if (refreshTreeViewProgress()) panel.model = panelModel(currentPanelWidth(panel))
}

/** Move the focused-row marker without rebuilding the full template tree. */
const refreshTreeFocus = (): void => {
  if (!panelOpen() || !treeShown() || !hasTreeView()) return
  const panel = currentPanel()
  if (panel === null) return
  if (panel.model.tree?.focusedKey === focusedTreeKey()) return
  panel.model = panelModel(currentPanelWidth(panel))
}

let lastFocusCentre: { readonly x: number; readonly y: number } | null | undefined

/** The focused row follows the view; on the world map, only when its centre moves. */
const followViewFocus = (): void => {
  if (currentSurface().kind === 'world') {
    const centre = viewportCentre()
    if (
      lastFocusCentre !== undefined &&
      (centre === null
        ? lastFocusCentre === null
        : lastFocusCentre?.x === centre.x && lastFocusCentre.y === centre.y)
    )
      return
    lastFocusCentre = centre
  }
  refreshTreeFocus()
}

const showView = (view: PanelView): void => {
  if (view === 'settings' && !showsSettings()) return
  panelSessions.setView(view)
  const panel = currentPanel()
  if (panel === null) return

  if (view === 'settings') openServersAskingForToken()
  if (view === 'appearance') refreshAccount(refreshView)
  if (treeShown()) buildTreeView()
  else clearTreeView()
  panel.model = panelModel(currentPanelWidth(panel))
  syncRailViews()
  syncSettingsVisible()
  notifyWorldTreeVisible()
  log(`panel view: ${view}`)
}

const handleSettings = (intent: SettingsIntent): void => {
  if (!showsSettings()) return
  // The guide points at the map, which the panel covers on a phone.
  if (intent.type === 'show-guide') {
    setOpen(false)
    showGuide()
  } else handleSettingsIntent(intent)
}

/** Make room beside the alliance drawer at `width`, and line its rail up again. */
const insetAllianceDrawer = (width: number): void => {
  if (allianceStage === null) return
  allianceDrawerInset.apply(allianceStage, width, GAP)
  const active = activeAllianceSurface()
  if (active !== null) positionAllianceRail(active)
}

const handlePanelIntent = (panel: PanelHost, intent: PanelIntent): void => {
  switch (intent.type) {
    case 'tree':
      handleTreeIntent(intent.intent, 'tree')
      break
    case 'favourites-tree':
      handleTreeIntent(intent.intent, 'claimed')
      break
    case 'favourites-retry':
      retryTemplateClaims(panelSurface, rerenderTree)
      break
    case 'favourites-visibility':
      setShowOtherClaims(intent.showOthers)
      break
    case 'region-claim':
      openClaimTool()
      break
    case 'presence-fly':
      flyToPainter(intent.key)
      break
    case 'presence-ban':
      banRow(intent.key, intent.scope)
      break
    case 'presence-unban':
      unbanRow(intent.key)
      break
    case 'claim-fly':
      flyToClaim(intent.key)
      break
    case 'claim-clear':
      void clearClaim(intent.key, rerenderTree)
      break
    case 'navigate':
      showView(intent.view)
      break
    case 'close':
      setOpen(false)
      break
    case 'reload-tiles':
      void reloadTiles()
      break
    case 'popout':
      mountNotificationsIn(intent.open ? (panel.shadowRoot?.querySelector('dialog') ?? null) : null)
      poppedOut = intent.open
      showView(currentView())
      followPanel(surfaceCloseDurationMs(panel, '--caelestis-duration-medium'))
      break
    case 'resize-preview':
      insetAllianceDrawer(intent.width)
      invalidateOverlayControlsEdge()
      redraw()
      break
    case 'resize-commit':
      setState({ panelWidth: intent.width })
      insetAllianceDrawer(intent.width)
      break
    case 'appearance':
      handleAppearanceIntent(
        {
          ...surfaceAppearanceStore(panelSurface),
          picker: (open) => {
            colourPickerOpen = open
          },
        },
        intent.intent,
      )
      break
    case 'settings':
      handleSettings(intent.intent)
      break
  }
}

const buildPanel = (): PanelHost => {
  const panel = (panelHost?.ownerDocument ?? document).createElement('caelestis-panel')
  panel.id = currentPanelId()
  panel.setAttribute('aria-label', panelTitle(panelSurface))
  const alliance = !hasOwnRail()
  Object.assign(panel.style, {
    position: alliance ? 'absolute' : 'fixed',
    zIndex: PANEL_LAYER,
    display: 'block',
    minHeight: '0',
    overflow: 'hidden',
    borderRadius: 'var(--panel-radius, var(--caelestis-radius))',
  } satisfies Partial<CSSStyleDeclaration>)
  if (alliance) {
    Object.assign(panel.style, {
      right: '0',
      top: `${allianceStage?.offsetTop ?? 0}px`,
      bottom: '0',
    })
  } else {
    placeWorldPanel(panel)
    mountPanelRail(panel)
  }
  panel.model = panelModel()
  applyWplaceTheme(panel)
  panel.addEventListener('caelestis-panel-intent', (event) =>
    handlePanelIntent(panel, event.detail),
  )
  return panel
}

const setOpen = (next: boolean): void => {
  panelSessions.setOpen(next)
  syncPanelButtons()
  const existing = document.getElementById(currentPanelId())
  if (!panelOpen()) {
    cancelTreeActionSetup(new Error('panel closed'))
    mountNotificationsIn(null)
    if (existing !== null)
      closeSurface(existing, () => {
        existing.remove()
        followPanel(0)
      })
    poppedOut = false
    if (panelSessions.scope() === 'alliance') {
      allianceDrawerInset.clear()
      const active = activeAllianceSurface()
      if (active !== null) positionAllianceRail(active)
    }
    syncSettingsVisible()
    // Map-anchored controls glide into the reclaimed width in lockstep with the drawer.
    glideOverlayControls(existing === null ? 0 : surfaceCloseDurationMs(existing))
    followPanel(existing === null ? 0 : surfaceCloseDurationMs(existing))
    redraw()
    syncToastPlacement(currentPanelId())
    return
  }
  // A node still running its exit transition is reused so the reopen reverses in place.
  if (existing !== null && !cancelSurfaceClose(existing)) return
  if (existing !== null) existing.dataset.state = 'open'
  else if (hasOwnRail()) panelSide = sideOfPanelButton()
  insetAllianceDrawer(panelWidthForViewport(getState().panelWidth))
  const host = panelHost ?? document.body
  const panel = existing ?? buildPanel()
  if (existing === null) {
    // The challenges stay open for presses elsewhere, and would lie over the panel.
    closeChallenges()
    host.appendChild(panel)
  }
  // The layout fills the rail on the next frame, then keeps its items with the panel as it slides.
  followPanel(0)
  // Map-anchored controls glide out of the panel's way in step with its slide. That starts once the
  // panel's shadow styles exist, a frame or more after connection, and they define its duration:
  // read from the theme token Panel.element's --pane-open-dur points at.
  openSurface(panel, () => {
    const slide = surfaceCloseDurationMs(panel, '--caelestis-duration-medium')
    glideOverlayControls(slide)
    followPanel(slide)
  })
  // Refreshes skip a closed panel, so whatever the claimed list was built from may have moved.
  markClaimedTreeStale()
  showView(currentView())
  void primeFromCache(rerenderTree)
  redraw()
  syncToastPlacement(currentPanelId())
}

/** Open or close the panel for the canvas currently in front of the user. */
export const togglePanel = (): void => setOpen(!panelOpen())

/** Leave room to draw on phones, including when a desktop editing session is resized. */
const closePanelForMobileDrawing = (): void => {
  if (panelOpen() && isClaimModeActive() && window.matchMedia(PHONE).matches) setOpen(false)
}

const togglePanelFor = (scope: PanelScope): void => {
  const next = !panelSessions.isOpen(scope)
  if (scope !== panelSessions.scope()) {
    panelSessions.setOpen(next, scope)
    syncPanelButtons()
    return
  }
  setOpen(next)
}

const unmountSelectedPanel = (): void => {
  mountNotificationsIn(null)
  document.getElementById(currentPanelId())?.remove()
  syncToastPlacement(currentPanelId())
  if (panelSessions.scope() === 'alliance') allianceDrawerInset.clear()
  clearTreeView()
  syncSettingsVisible()
}

const selectAlliancePanelSurface = (active: ActiveAllianceSurface | null): void => {
  unmountAllianceRail()
  if (active === null) {
    if (panelSessions.scope() === 'alliance') unmountSelectedPanel()
    panelSessions.select('world')
    panelSurface = WORLD_TEMPLATE_SURFACE
    panelHost = document.body
    allianceStage = null
    if (panelSessions.isOpen()) setOpen(true)
    else syncPanelButtons()
    return
  }

  mountAllianceRail(active)
  const nextHost = active.stage.parentElement ?? active.stage
  const changed =
    panelSessions.scope() !== 'alliance' ||
    !sameTemplateSurface(panelSurface, active.surface) ||
    panelHost !== nextHost ||
    allianceStage !== active.stage
  if (!changed) {
    syncPanelButtons()
    return
  }

  unmountSelectedPanel()
  panelSessions.select('alliance')
  panelSurface = active.surface
  panelHost = nextHost
  allianceStage = active.stage
  if (panelSessions.isOpen()) setOpen(true)
  else syncPanelButtons()
}

/** Whether the open world tree presents this template after search, filters, and collapse. */
const isWorldTemplatePresented = (server: ServerConnection, templateId: string): boolean =>
  worldTreeOnScreen() && treeViewPresents(serverTemplateTreeKey(server, templateId))

/** The panel hides while the template studio is open, and comes back if it was open before. */
let hiddenForStudio = false

const followTemplateStudio = (open: boolean): void => {
  if (open) {
    hiddenForStudio = panelOpen()
    if (hiddenForStudio) setOpen(false)
    return
  }
  if (hiddenForStudio && !panelOpen()) setOpen(true)
  hiddenForStudio = false
}

/** Install the rail, the panel it opens, and everything that redraws the panel's current view. */
export const installPanel = (): void => {
  void ensureLocalTags()
    .then(refreshView)
    .catch(() => showToast(m.panel_tags_load_failed(), 'error'))
  panelSessions.select('world')
  panelHost = document.body
  installTreeView({
    surface: () => panelSurface,
    rerender: rerenderTree,
    render: renderTree,
    addServer: () => showView('settings'),
  })
  installRail({
    isOpen: (scope) => panelSessions.isOpen(scope),
    toggleWorld: () => togglePanelFor('world'),
    toggleAlliance: (active) => {
      selectAlliancePanelSurface(active)
      togglePanelFor('alliance')
    },
    insetAllianceDrawer: (active) => {
      if (!panelSessions.isOpen('alliance')) return
      const panel = active.stage.ownerDocument.getElementById(ALLIANCE_PANEL_ID)
      const measuredWidth = panel?.getBoundingClientRect().width ?? 0
      const width = measuredWidth > 0 ? measuredWidth : panelWidthForViewport(getState().panelWidth)
      allianceDrawerInset.apply(active.stage, width, GAP)
    },
  })
  onClaimEditorChange(closePanelForMobileDrawing)
  // Edit layout dims the panel around its rail, and docks it if it's popped out. On a phone it leaves
  // the rail alone on screen, and the panel fills it again after.
  onEditLayoutChange(() => {
    const panel = currentPanel()
    if (panel === null || !hasOwnRail()) return
    panel.model = fillsScreen() ? panelModel() : panelModel(currentPanelWidth(panel))
    placeWorldPanel(panel)
    followPanel(0)
    // On a phone, the templates are back on screen.
    notifyWorldTreeVisible()
  })
  // The Painters drawer's claim button follows the editor opening and closing, not every drag step.
  let claimModeWasActive = isClaimModeActive()
  onClaimEditorChange(() => {
    if (isClaimModeActive() === claimModeWasActive) return
    claimModeWasActive = !claimModeWasActive
    refreshPresenceDrawer()
  })
  // Headcounts and region claims arrive over the socket; the Painters drawer has to follow them.
  onPresenceChange(() =>
    measureProfile('Presence drawer', () => {
      recordProfileCounter('Presence drawer notifications')
      refreshPresenceDrawer()
    }),
  )
  onViewChange(followViewFocus, 'Template tree focus')
  onTemplateStudioChange(followTemplateStudio)
  setAlarmPresenter(isWorldTemplatePresented)
  window.addEventListener('resize', () => {
    invalidateOverlayControlsEdge()
    closePanelForMobileDrawing()
    positionRail()
    positionChargeForecast()
    const panel = currentPanel()
    if (panel !== null) {
      const width = panelWidthForViewport(getState().panelWidth)
      panel.model = panelModel(width)
      if (hasOwnRail()) placeWorldPanel(panel)
      if (allianceStage !== null) allianceDrawerInset.apply(allianceStage, width, GAP)
    }
    const active = activeAllianceSurface()
    if (active !== null) positionAllianceRail(active)
    redraw()
  })
  // Once, here, rather than each time a view is built: subscribing from inside a view would add a
  // fresh listener on every switch back to it.
  let previousState = getState()
  onStateChange((next) => {
    const expansionOnly = onlyExpansionChanged(previousState, next)
    const serversChanged = previousState.servers !== next.servers
    previousState = next
    if (serversChanged && panelOpen()) void primeFromCache(rerenderTree)
    if (expansionOnly) redrawView()
    else refreshView()
  })
  onServerSnapshot(followServerSnapshot)
  onAllianceManifestChange(refreshView)
  onSettingsViewChange(refreshSettings)
  // A feature switched here or in another tab: its switch, and the Painters drawer's claim button.
  onFeatureChange(() => {
    refreshSettings()
    refreshPresenceDrawer()
  })
  // A patch switched from the console must not leave an open settings view showing the old state.
  onWplacePatchChange(refreshSettings)
  // The same for any setting changed in the extension's toolbar popup or another tab.
  onStoredValueChange(refreshSettings)
  onOtherBuildChange(refreshSettings)
  onActiveAllianceSurfaceChange(selectAlliancePanelSurface)
  selectAlliancePanelSurface(activeAllianceSurface())
  onLocalChange(
    frameQueue(() => {
      if (treeShown()) refreshView()
    }),
  )
  onOfficialOverlaysChange(
    frameQueue(() => {
      if (treeShown() && panelSurface.kind === 'world') refreshView()
    }),
  )
  // A new HQ snapshot and native canvas writes in one frame cost one rebuild between them.
  let pendingCanvasWrites = new Set<object>()
  let artboardPixelsChanged = false
  const refreshAllianceProgress = frameQueue(() => {
    const writes = pendingCanvasWrites
    const changed = artboardPixelsChanged
    pendingCanvasWrites = new Set()
    artboardPixelsChanged = false
    if (!treeShown() || panelSurface.kind === 'world') return
    if (changed) {
      refreshView()
      return
    }
    if (writes.size === 0) return
    const active = activeAllianceSurface()
    if (active === null || !sameTemplateSurface(active.surface, panelSurface)) return
    if (canvasWritesTouchArtboard(active, writes)) refreshView()
  })
  onCanvasWrite((canvas) => {
    pendingCanvasWrites.add(canvas)
    refreshAllianceProgress()
  })
  const artboardPixelsChange = (): void => {
    artboardPixelsChanged = true
    refreshAllianceProgress()
  }
  onArtboardPixelsChange(artboardPixelsChange)
  onHeadquartersTilesChange(artboardPixelsChange)
  pixelAccounting.onChange(
    frameQueue(() => {
      if (!treeShown()) return
      // Sorted by progress, a tick can reorder rows, so only a rebuild is correct.
      const { field } = getState().sort
      if (field === 'progress' || field === 'mismatched') {
        refreshView()
        return
      }
      refreshTreeProgress()
    }),
  )
  onServerStatusChange(() => {
    if (treeShown()) refreshView()
  })
  onServerAlarmChange(() => {
    if (treeShown()) refreshView()
  })
  for (const ending of ['dragend', 'focusout'])
    document.addEventListener(ending, repayRefresh, true)
  document.addEventListener(
    'pointerdown',
    (event) => {
      const panel = document.getElementById(currentPanelId())
      if (panel !== null && event.composedPath().includes(panel)) {
        heldPanelPointers.add(event.pointerId)
      }
    },
    true,
  )
  for (const ending of ['pointerup', 'pointercancel'] as const) {
    document.addEventListener(
      ending,
      (event) => {
        heldPanelPointers.delete(event.pointerId)
        repayRefresh()
      },
      true,
    )
  }
  window.addEventListener('blur', () => {
    heldPanelPointers.clear()
    repayRefresh()
  })
  // Opening wplace's paint drawer changes what the appearance grid is showing without changing any
  // state of ours. Only that view: the tree is expensive to rebuild and a colour click while
  // painting would rebuild it every time.
  onPaintSelectionChange(() => {
    if (currentView() === 'appearance') refreshView()
  })
}
