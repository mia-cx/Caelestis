import * as m from '@caelestis/i18n/messages'
import { assignShortcutBinding, currentShortcutPlatform } from '@caelestis/shared'
import type { SettingsIntent, SettingsModel } from '@caelestis/ui/elements'
import { prefetchAccessTokens } from '../application/token-inventory.js'
import { importFromOtherBuild, otherBuild, sendToOtherBuild } from '../build-transfer.js'
import {
  backendVersionOutdated,
  expectedBackendVersion,
  userscriptVersion,
} from '../client-metrics.js'
import { log } from '../debug.js'
import { setFeatureOn } from '../feature-switches.js'
import { featureSettingsModel, isFeatureId } from '../features.js'
import { applyGlobalSettingsIntent, globalSettingsModel } from '../global-settings.js'
import { consumeInvite } from '../invite.js'
import { notifyListeners } from '../listeners.js'
import { redraw } from '../map-view.js'
import { MARKER_BUDGET_OPTIONS } from '../marker-budget.js'
import { runningBuild } from '../page-claim.js'
import { isProfileEnabled, profileReport, profileSnapshot, resetProfile } from '../profile.js'
import {
  connectServer,
  onServerRemoved,
  removeServer,
  serverByUrl,
  serverLabel,
} from '../server-connections.js'
import { getState, MAX_CONNECTED_SERVERS, setState } from '../settings.js'
import { activeShortcutBindings } from '../shortcuts.js'
import { wplaceOptions } from '../wplace-switches.js'
import { isWplaceDarkTheme, toggleWplaceTheme } from '../wplace-theme.js'
import {
  accessTokensModel,
  createServerAccessToken,
  loadMoreAccessTokens,
  reloadAccessTokens,
  revokeServerAccessToken,
} from './access-tokens.js'
import { requestConfirmation, showAmbientToast, showToast } from './notification-host.js'
import { syncPanelButtons } from './rail.js'

/**
 * The panel's settings view: its model, what its intents do, and the state only it keeps — which
 * server rows are open, what each is waiting on, and the last shortcut change.
 */

/** Which servers' rows are open. Kept across re-renders, which rebuild the whole pane. */
const expandedServers = new Set<string>()

/** Servers whose row has already been opened for them, so it is done once and not fought over. */
const autoExpanded = new Set<string>()

onServerRemoved((url) => {
  expandedServers.delete(url)
  autoExpanded.delete(url)
})

const settingsMessages = new Map<string, string>()
/** The last recorded chord and the actions it displaced, shown until the next change. */
let shortcutChange: NonNullable<SettingsModel['shortcuts']['lastChange']> | undefined
const pendingServers = new Set<string>()
let addServerPending = false
let addServerMessage: string | undefined
let profileStatus: string | undefined

const formatBytes = (value: number | null): string => {
  if (value === null) return m.profile_unavailable()
  if (value < 1024) return `${value} B`
  const units = ['KiB', 'MiB', 'GiB']
  let amount = value / 1024
  let unit = units[0] ?? 'KiB'
  for (let index = 1; index < units.length && amount >= 1024; index++) {
    amount /= 1024
    unit = units[index] ?? unit
  }
  return `${amount.toFixed(amount >= 100 ? 0 : amount >= 10 ? 1 : 2)} ${unit}`
}

const formatMilliseconds = (value: number): string => `${value.toFixed(value >= 10 ? 1 : 2)} ms`

/**
 * Open the row of each server asking for a token, the first time the settings view is shown with
 * it asking: the one thing it needs is inside. Only the first time, or it could never be closed.
 */
export const openServersAskingForToken = (): void => {
  for (const server of getState().servers) {
    if (server.status === 'needs-token' && !autoExpanded.has(server.url)) {
      autoExpanded.add(server.url)
      expandedServers.add(server.url)
    }
  }
}

/** The settings view's model. */
export const settingsModel = (): SettingsModel => {
  const state = getState()
  const snapshot = isProfileEnabled() ? profileSnapshot() : null
  const extension = runningBuild() === 'extension'
  return {
    userscriptVersion,
    build: runningBuild(),
    otherBuild: otherBuild() ?? undefined,
    servers: state.servers.map((server) => {
      const message = settingsMessages.get(server.url)
      const info = server.info
      const version = [info?.version, info?.build].filter(Boolean).join(' · ')
      return {
        url: server.url,
        name: server.info?.name ?? server.url,
        status: server.status,
        ...(version === '' ? {} : { version }),
        ...(backendVersionOutdated(info?.version, expectedBackendVersion)
          ? { outdated: { expected: expectedBackendVersion } }
          : {}),
        ...(server.error === undefined ? {} : { error: server.error }),
        expanded: expandedServers.has(server.url),
        tokenSaved: server.token !== null,
        ...(server.tokenUsable === undefined ? {} : { tokenUsable: server.tokenUsable }),
        isAdmin: server.isAdmin,
        ...(server.isAdmin && expandedServers.has(server.url)
          ? { accessTokens: accessTokensModel(server, refreshSettings) }
          : {}),
        ...(pendingServers.has(server.url) ? { pending: true } : {}),
        ...(message === undefined ? {} : { message }),
      }
    }),
    features: featureSettingsModel(),
    ...(addServerPending ? { addServerPending: true } : {}),
    ...(addServerMessage === undefined ? {} : { addServerMessage }),
    colourNavigationOrder: state.colourNavigationOrder,
    ...globalSettingsModel('tab'),
    // The extension's store updates it, so there is no update notification to switch.
    notifyUpdates: extension ? undefined : state.notifyUpdates,
    accessibility: { falseType: wplaceOptions().falseType, cursors: wplaceOptions().cursors },
    darkTheme: isWplaceDarkTheme(),
    markerBudget: state.markerBudget,
    markerBudgetOptions: MARKER_BUDGET_OPTIONS,
    shortcuts: {
      platform: currentShortcutPlatform(),
      bindings: activeShortcutBindings(),
      customised: Object.keys(state.shortcutOverrides).length > 0,
      ...(shortcutChange === undefined ? {} : { lastChange: shortcutChange }),
    },
    ...(snapshot === null
      ? {}
      : {
          profile: {
            note: m.profile_note(),
            metrics: [
              {
                id: 'main',
                label: m.profile_measured_cpu(),
                value: `${snapshot.cpu.main.dutyPercent.toFixed(2)}%`,
              },
              {
                id: 'worker',
                label: m.profile_worker_cpu(),
                value: `${snapshot.cpu.worker.dutyPercent.toFixed(2)}%`,
              },
              {
                id: 'gpu',
                label: m.profile_overlay_gpu(),
                value:
                  snapshot.gpu.supported === false
                    ? m.profile_unavailable()
                    : snapshot.gpu.count === 0
                      ? m.profile_waiting_for_frame()
                      : formatMilliseconds(snapshot.gpu.averageMs),
              },
              {
                id: 'buffers',
                label: m.profile_known_buffers(),
                value: formatBytes(snapshot.memory.knownTotalBytes),
              },
              {
                id: 'heap',
                label: m.profile_page_heap(),
                value: formatBytes(snapshot.memory.pageUsedJSHeapBytes),
              },
              {
                id: 'frames',
                label: m.profile_frame_p95(),
                value:
                  snapshot.frames.count === 0
                    ? m.profile_waiting_for_frame()
                    : `${formatMilliseconds(snapshot.frames.p95Ms)} · ${snapshot.frames.estimatedFps?.toFixed(0) ?? '0'} fps`,
              },
              {
                id: 'long-tasks',
                label: m.profile_long_tasks(),
                value: !snapshot.longTasks.supported
                  ? m.profile_unsupported()
                  : !snapshot.longTasks.observing
                    ? m.profile_observer_unavailable()
                    : `${snapshot.longTasks.count} · ${formatMilliseconds(snapshot.longTasks.totalMs)}`,
              },
            ],
            ...(profileStatus === undefined ? {} : { status: profileStatus }),
          },
        }),
  }
}

const listeners = new Set<() => void>()

/** Ask the settings view, if it is showing, to redraw from `settingsModel`. */
const refreshSettings = (): void => notifyListeners(listeners, 'settings view listener failed')

/** Follow changes the settings view shows that only this controller knows about. */
export const onSettingsViewChange = (listener: () => void): void => {
  listeners.add(listener)
}

let profileTimer: number | null = null

/**
 * Tell the controller whether the settings view is on screen. While it is and profiling is on, it
 * redraws every second: the profile's numbers have no change event of their own.
 */
export const setSettingsVisible = (visible: boolean): void => {
  const wanted = visible && isProfileEnabled()
  if (wanted && profileTimer === null) {
    profileTimer = window.setInterval(refreshSettings, 1_000)
  } else if (!wanted && profileTimer !== null) {
    window.clearInterval(profileTimer)
    profileTimer = null
  }
}

const serverLimitMessage = (): string => m.server_limit({ max: MAX_CONNECTED_SERVERS })

const addServer = async (value: string): Promise<void> => {
  if (addServerPending) return
  addServerPending = true
  addServerMessage = m.server_connecting()
  refreshSettings()
  try {
    const outcome = await connectServer(value, null)
    switch (outcome.kind) {
      case 'connected':
        addServerMessage = undefined
        break
      case 'superseded':
        break
      case 'already':
        addServerMessage = m.server_already_connected({ url: outcome.server.url })
        break
      case 'busy':
        addServerMessage = outcome.disconnecting
          ? m.server_still_disconnecting_url({ url: outcome.url })
          : m.server_still_connecting_url({ url: outcome.url })
        break
      case 'unreachable':
      case 'refused':
        addServerMessage = m.server_unreachable_add({ url: outcome.server.url })
        break
      case 'full':
        addServerMessage = serverLimitMessage()
        break
    }
  } finally {
    addServerPending = false
    refreshSettings()
  }
}

const updateServerToken = async (url: string, token: string): Promise<void> => {
  if (serverByUrl(url) === undefined || pendingServers.has(url)) return
  pendingServers.add(url)
  settingsMessages.set(url, m.server_checking())
  refreshSettings()
  try {
    const outcome = await connectServer(url, token)
    switch (outcome.kind) {
      case 'connected':
      case 'full':
        expandedServers.delete(url)
        settingsMessages.delete(url)
        break
      case 'already':
      case 'superseded':
        settingsMessages.delete(url)
        break
      case 'busy':
        settingsMessages.set(
          url,
          outcome.disconnecting ? m.server_still_disconnecting() : m.server_still_connecting(),
        )
        break
      case 'refused':
        settingsMessages.set(url, m.server_token_refused())
        break
      case 'unreachable':
        settingsMessages.set(
          url,
          outcome.server.error === undefined
            ? m.server_unreachable()
            : m.server_unreachable_error({ error: outcome.server.error }),
        )
        break
    }
  } finally {
    pendingServers.delete(url)
    refreshSettings()
  }
}

/**
 * Disconnect: take the server out of the list, and everything it put on this machine with it.
 * The connection's own teardown (`removeServer`) clears every per-server cache.
 */
const disconnectServer = async (url: string): Promise<void> => {
  if (serverByUrl(url) === undefined) return
  await removeServer(url)
  redraw()
  refreshSettings()
}

/**
 * Consume an invite fragment left in the address bar, at startup and on `hashchange`.
 *
 * `history.replaceState` clears it without reloading, firing `hashchange` again, or disturbing
 * Wplace's own query string and history state. The outcome always shows, whatever the activity
 * preference and whether the panel has mounted: a painter who opened a link sees nothing else.
 */
export const openInviteFromLocation = async (): Promise<void> => {
  const outcome = await consumeInvite(location.hash, () =>
    history.replaceState(history.state, '', location.pathname + location.search),
  )
  switch (outcome?.kind) {
    case 'malformed':
      showAmbientToast(m.invite_invalid(), 'error')
      break
    case 'busy':
      showAmbientToast(m.invite_busy({ url: outcome.url }), 'error')
      break
    case 'already':
      showAmbientToast(m.invite_already({ server: serverLabel(outcome.server) }), 'info')
      break
    case 'connected':
      showAmbientToast(m.invite_connected({ server: serverLabel(outcome.server) }), 'info')
      break
    case 'full':
      showAmbientToast(serverLimitMessage(), 'error')
      break
    case 'refused':
      showAmbientToast(m.invite_refused({ url: outcome.server.url }), 'error')
      break
    case 'unreachable':
      showAmbientToast(m.invite_unreachable({ url: outcome.server.url }), 'error')
      break
    case 'superseded':
      showAmbientToast(m.invite_superseded(), 'info')
      break
  }
  refreshSettings()
}

/** Import from or send to the other build, after one confirmation. */
const moveSettings = async (
  direction: 'import-from-other-build' | 'send-to-other-build',
): Promise<void> => {
  const other = otherBuild()
  if (other === null) return
  const importing = direction === 'import-from-other-build'
  const confirmed = await requestConfirmation({
    title: importing
      ? m.build_import_title({ build: other })
      : m.build_send_title({ build: other }),
    body: importing ? m.build_import_body({ build: other }) : m.build_send_body({ build: other }),
    note: m.build_move_note(),
    confirmLabel: importing ? m.build_import() : m.build_send(),
  })
  if (!confirmed) return
  try {
    if (importing) await importFromOtherBuild()
    else {
      await sendToOtherBuild()
      showToast(m.build_sent({ build: other }))
    }
  } catch (error) {
    showToast(
      importing ? m.build_import_failed({ build: other }) : m.build_send_failed({ build: other }),
      'error',
    )
    log('moving settings failed', String(error))
  }
}

/** Carry out one intent from the settings view. */
export const handleSettingsIntent = (intent: SettingsIntent): void => {
  switch (intent.type) {
    case 'add-server':
      void addServer(intent.url)
      break
    case 'disconnect-server':
      void disconnectServer(intent.url)
      break
    case 'toggle-server':
      if (intent.expanded) {
        expandedServers.add(intent.url)
        const server = serverByUrl(intent.url)
        if (server?.isAdmin === true) reloadAccessTokens(server, refreshSettings)
      } else expandedServers.delete(intent.url)
      refreshSettings()
      break
    case 'prefetch-server': {
      const server = serverByUrl(intent.url)
      if (server !== undefined) prefetchAccessTokens(server)
      break
    }
    case 'update-server-token':
      void updateServerToken(intent.url, intent.token)
      break
    case 'load-more-access-tokens': {
      const server = serverByUrl(intent.url)
      if (server?.isAdmin === true) loadMoreAccessTokens(server, refreshSettings)
      break
    }
    case 'create-access-token': {
      const server = serverByUrl(intent.url)
      if (server?.isAdmin === true)
        createServerAccessToken(server, intent.label, intent.scope, refreshSettings)
      break
    }
    case 'revoke-access-token': {
      const server = serverByUrl(intent.url)
      if (server?.isAdmin === true)
        revokeServerAccessToken(server, intent.tokenHash, intent.label, refreshSettings)
      break
    }
    case 'set-colour-navigation-order':
      setState({ colourNavigationOrder: intent.value })
      break
    case 'set-simulated-input':
    case 'set-boolean':
      applyGlobalSettingsIntent(intent, 'tab')
      refreshSettings()
      break
    case 'import-from-other-build':
    case 'send-to-other-build':
      void moveSettings(intent.type)
      break
    case 'set-wplace-patch':
      // Redraws this view through the change listener installed with the panel.
      applyGlobalSettingsIntent(intent, 'tab')
      break
    case 'set-accessibility':
      applyGlobalSettingsIntent(intent, 'tab')
      refreshSettings()
      break
    case 'set-feature':
      // The panel redraws from the switch, which the feature follows live.
      if (isFeatureId(intent.id)) setFeatureOn(intent.id, intent.on)
      break
    case 'set-dark-theme':
      // The switch can finish a frame later, when it has to go through Wplace's settings dialog.
      if (isWplaceDarkTheme() !== intent.value) toggleWplaceTheme()
      requestAnimationFrame(refreshSettings)
      break
    case 'set-marker-budget': {
      const option = MARKER_BUDGET_OPTIONS.find((candidate) => candidate === intent.value)
      if (option !== undefined) setState({ markerBudget: option })
      break
    }
    case 'set-shortcut-binding': {
      const { overrides, displaced } = assignShortcutBinding(
        getState().shortcutOverrides,
        intent.id,
        intent.binding,
      )
      shortcutChange = intent.binding === null ? undefined : { id: intent.id, displaced }
      setState({ shortcutOverrides: overrides })
      syncPanelButtons()
      refreshSettings()
      break
    }
    case 'reset-shortcut-bindings':
      shortcutChange = undefined
      setState({ shortcutOverrides: {} })
      syncPanelButtons()
      refreshSettings()
      break
    case 'reset-profile':
      resetProfile()
      profileStatus = m.profile_reset()
      refreshSettings()
      break
    case 'copy-profile':
      if (navigator.clipboard === undefined) {
        profileStatus = m.profile_clipboard_unavailable()
        refreshSettings()
        break
      }
      void navigator.clipboard.writeText(profileReport()).then(
        () => {
          profileStatus = m.profile_copied()
          refreshSettings()
        },
        () => {
          profileStatus = m.profile_clipboard_unavailable()
          refreshSettings()
        },
      )
      break
  }
}
