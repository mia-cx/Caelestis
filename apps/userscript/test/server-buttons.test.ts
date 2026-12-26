import { expect, it, vi } from 'vitest'
import { startCaptureMode, stopClaimMode } from '../src/claim-editor.js'
import { installClaims } from '../src/claims.js'
import { setFeatureOn } from '../src/feature-switches.js'
import { installKeyboardShortcuts } from '../src/keyboard-shortcuts.js'
import { forgetServer, getState, type ServerConnection, setState } from '../src/settings.js'
import { installLayout, openEditLayout } from '../src/ui/layout.js'
import { panelToggleId } from '../src/ui/rail.js'

/*
 * Claims, Other painters and the finish calendar do nothing without a server, so they wait for the
 * painter's first one, whatever state it's in.
 */

const offline: ServerConnection = {
  url: 'https://templates.example',
  info: null,
  token: null,
  status: 'unreachable',
  isAdmin: false,
  season: null,
}

const SERVER_BUTTONS = [
  panelToggleId('claims'),
  panelToggleId('painters'),
  panelToggleId('finishCalendar'),
]

const shown = (id: string): boolean => document.getElementById(id) !== null

const editor = () => {
  const host = document.querySelector('caelestis-edit-layout')
  if (host === null) throw new Error('edit layout is not mounted')
  return host
}

const act = (detail: HTMLElementEventMap['caelestis-edit-layout-intent']['detail']) =>
  editor().dispatchEvent(new CustomEvent('caelestis-edit-layout-intent', { detail }))

it('shows the buttons that need a server only while one is saved, where the layout kept them', async () => {
  installLayout()
  await vi.waitFor(() => expect(shown(panelToggleId('friends'))).toBe(true))
  expect(SERVER_BUTTONS.filter(shown)).toEqual([])

  // Offline, and never reached: the painter has a server all the same.
  setState({ servers: [offline] })
  await vi.waitFor(() => expect(SERVER_BUTTONS.filter(shown)).toEqual(SERVER_BUTTONS))

  // The painter hides Claims, then removes the server.
  openEditLayout()
  act({ type: 'hide', id: 'c-claims' })
  act({ type: 'done' })
  forgetServer(offline.url)
  await vi.waitFor(() => expect(SERVER_BUTTONS.filter(shown)).toEqual([]))

  // Edited and saved while they're away, the layout still holds each where it was.
  openEditLayout()
  const hidden = editor().model.hidden.map(({ id }) => id)
  expect(hidden).toEqual(['w-overlays'])
  act({ type: 'hide', id: 'c-friends' })
  act({ type: 'size', id: 'c-measure', size: 's' })
  act({ type: 'done' })
  setState({ servers: [offline] })
  await vi.waitFor(() => expect(shown(panelToggleId('painters'))).toBe(true))
  expect(shown(panelToggleId('finishCalendar'))).toBe(true)
  expect(shown(panelToggleId('claims'))).toBe(false)
  openEditLayout()
  expect(editor().model.hidden.map(({ id }) => id)).toEqual(['w-overlays', 'c-claims', 'c-friends'])
  act({ type: 'cancel' })
  forgetServer(offline.url)
})

it('keeps the way out of a capture on screen without a server', async () => {
  installLayout()
  await vi.waitFor(() => expect(shown(panelToggleId('friends'))).toBe(true))
  expect(shown(panelToggleId('claims'))).toBe(false)
  installClaims()
  startCaptureMode({ purpose: 'capture', capture: async () => null })
  await vi.waitFor(() => expect(shown(panelToggleId('claims'))).toBe(true))
  stopClaimMode()
  await vi.waitFor(() => expect(shown(panelToggleId('claims'))).toBe(false))
})

it('shows the way out of a capture after a feature was switched off', async () => {
  installLayout()
  await vi.waitFor(() => expect(shown(panelToggleId('measure'))).toBe(true))
  setFeatureOn('measure', false)
  await vi.waitFor(() => expect(shown(panelToggleId('measure'))).toBe(false))
  startCaptureMode({ purpose: 'capture', capture: async () => null })
  await vi.waitFor(() => expect(shown(panelToggleId('claims'))).toBe(true))
  stopClaimMode()
  setFeatureOn('measure', true)
})

it('leaves the other painters switch alone when its key is pressed with no server', () => {
  const dispose = installKeyboardShortcuts('windows-linux')
  const press = () => {
    const event = new KeyboardEvent('keydown', {
      key: 'q',
      code: 'KeyQ',
      bubbles: true,
      cancelable: true,
    })
    document.body.dispatchEvent(event)
    return event.defaultPrevented
  }
  const before = getState().showPresence
  expect(press()).toBe(false)
  expect(getState().showPresence).toBe(before)

  setState({ servers: [offline] })
  expect(press()).toBe(true)
  expect(getState().showPresence).toBe(!before)
  forgetServer(offline.url)
  dispose()
})
