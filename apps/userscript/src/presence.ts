import { currentSurface } from './alliance-surface.js'
import { onFeatureChange } from './feature-switches.js'
import { type Stop, stopAll } from './listeners.js'
import { onMapFrame, requestMapFrame, screenProjection } from './map-view.js'
import { presenceMaskMemoryBytes } from './presence-claims.js'
import { followEventTeam, installPresence, onPresenceChange } from './presence-client.js'
import {
  presenceLabelMemoryBytes,
  renderPresenceLabels,
  stopPresenceLabels,
} from './presence-labels.js'
import { observePresenceFrame } from './presence-local.js'
import { onSceneHoverChange } from './presence-scene.js'
import { registerProfileMemorySource } from './profile.js'
import { onStateChange } from './settings.js'
import { startPainterMenu } from './ui/painter-menu.js'

/**
 * Install presence once: where this tab is looking and drafting, which the other painters, claims
 * and the capture lobby share. Each of those starts with its feature switch.
 */
export const installPresenceFeatures = (): void => {
  registerProfileMemorySource('Presence region masks', presenceMaskMemoryBytes)
  registerProfileMemorySource('Presence component labels', presenceLabelMemoryBytes)
  installPresence()
  // MapLibre coalesces message bursts into one frame, which also refreshes the screen controls.
  onPresenceChange(requestMapFrame)
  onSceneHoverChange(requestMapFrame)
  // A switch, here or from the popup, changes what the layer draws.
  onStateChange(requestMapFrame)
  onFeatureChange(requestMapFrame)
  // The socket is throttled inside, so feeding it every frame costs a rect comparison.
  onMapFrame(observePresenceFrame, 'Presence viewport')
}

/**
 * The other painters: their name tags on the map and the right-click menu over them, and this
 * painter's event team on event servers, so the others see it beside their name.
 */
export const startOtherPainters = (): Stop =>
  stopAll(
    followEventTeam(),
    startPainterMenu(),
    onMapFrame((frame) => {
      if (currentSurface().kind === 'world') renderPresenceLabels(frame, screenProjection())
    }, 'Presence labels'),
    stopPresenceLabels,
  )
