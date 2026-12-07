import { afterEach, describe, expect, it, vi } from 'vitest'
import { importStateModules } from './state-modules.js'

const STATE_KEY = 'caelestis.state.v2'
const SHARE_TILES_KEY = 'caelestis.setting.shareTiles'
const SHIFT_PAINT_KEY = 'caelestis.setting.simulatedInput.shift-paint'

/**
 * A tab or the popup: its modules over its own cache of one shared extension store. Writes reach
 * the store at once; nothing reaches another context's cache until a test delivers it, which is
 * the window in which storage notifications are still on their way.
 */
const extensionContext = async (store: Map<string, string>) => {
  vi.resetModules()
  const values = new Map(store)
  const storage = await import('../src/stored-values.js')
  const adopt = storage.useStoredValues(values, {
    persist: (key, value) => (value === null ? store.delete(key) : store.set(key, value)),
    fetch: async () => Object.fromEntries(store),
  })
  const state = await importStateModules()
  return { adopt, state }
}

const sharedStore = (stored: Record<string, unknown>) =>
  new Map([[STATE_KEY, JSON.stringify(stored)]])

describe('global settings in the extension', () => {
  it('a popup change applies to an open tab without replacing its servers', async () => {
    const store = sharedStore({ servers: [{ url: 'https://example.test', token: 'saved' }] })
    const tab = await extensionContext(store)
    const loaded = tab.state.loadState()
    const listener = vi.fn()
    tab.state.onStateChange(listener)

    tab.adopt({ [SHARE_TILES_KEY]: 'false' })

    expect(tab.state.getState().shareTiles).toBe(false)
    expect(tab.state.getState().servers).toBe(loaded.servers)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it("ignores a change that only echoes the tab's own write", async () => {
    const store = sharedStore({})
    const tab = await extensionContext(store)
    tab.state.loadState()
    tab.state.setState({ shareTiles: false })
    const listener = vi.fn()
    tab.state.onStateChange(listener)

    tab.adopt({ [SHARE_TILES_KEY]: 'false', [STATE_KEY]: store.get(STATE_KEY) ?? null })

    expect(listener).not.toHaveBeenCalled()
  })

  it('a popup switch keeps a tab save it has not heard about yet', async () => {
    const store = sharedStore({ panelWidth: 400 })
    const tab = await extensionContext(store)
    const popup = await extensionContext(store)
    tab.state.loadState()

    tab.state.setState({ panelWidth: 500 })
    popup.state.storeGlobalSetting('shareTiles', false)

    const reloaded = (await extensionContext(store)).state.loadState()
    expect(reloaded.panelWidth).toBe(500)
    expect(reloaded.shareTiles).toBe(false)
  })

  it('a fresh tab starts with switches the popup set before any state was saved', async () => {
    const store = new Map<string, string>()
    const popup = await extensionContext(store)
    popup.state.storeGlobalSetting('shareTiles', false)

    const loaded = (await extensionContext(store)).state.loadState()

    expect(loaded.shareTiles).toBe(false)
  })

  it('Dangerous switches flipped in a tab and the popup at once both stand', async () => {
    const store = sharedStore({ simulatedInput: { 'cycle-colour': true } })
    const tab = await extensionContext(store)
    const popup = await extensionContext(store)
    tab.state.loadState()

    tab.state.setState({ simulatedInput: {} })
    popup.state.storeSimulatedInput('shift-paint', true)
    tab.adopt({ [SHIFT_PAINT_KEY]: store.get(SHIFT_PAINT_KEY) ?? null })

    expect(tab.state.getState().simulatedInput).toEqual({ 'shift-paint': true })
    expect((await extensionContext(store)).state.loadState().simulatedInput).toEqual({
      'shift-paint': true,
    })
  })

  it('keep picking starts on only where the old drag pick worked, and then stays as set', async () => {
    const loaded = async (store: Map<string, string>) =>
      (await extensionContext(store)).state.loadState().simulatedInput
    const parentOff = sharedStore({
      simulatedInput: { 'drag-pick': true, 'middle-click-pick': true },
    })
    parentOff.set('caelestis.setting.simulatedInput.middle-click-pick', 'false')
    const bothOn = sharedStore({ simulatedInput: { 'drag-pick': true } })
    bothOn.set('caelestis.setting.simulatedInput.middle-click-pick', 'true')

    expect(await loaded(parentOff)).toEqual({})
    expect(await loaded(bothOn)).toEqual({ 'keep-picking': true })

    ;(await extensionContext(parentOff)).state.storeSimulatedInput('keep-picking', true)
    ;(await extensionContext(bothOn)).state.storeSimulatedInput('keep-picking', false)
    expect(await loaded(parentOff)).toEqual({ 'keep-picking': true })
    expect(await loaded(bothOn)).toEqual({})
  })

  it('a tab save keeps a popup switch it has not heard about yet', async () => {
    const store = sharedStore({ shareTiles: true })
    const tab = await extensionContext(store)
    const popup = await extensionContext(store)
    tab.state.loadState()

    popup.state.storeGlobalSetting('shareTiles', false)
    tab.state.setState({ panelWidth: 500 })

    const reloaded = (await extensionContext(store)).state.loadState()
    expect(reloaded.panelWidth).toBe(500)
    expect(reloaded.shareTiles).toBe(false)
  })
})

describe("filling painters' viewports", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const onScreen = (hover: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(hover: none)' && !hover,
    }))

  it('starts on where a pointer hovers and off on a touch screen', async () => {
    onScreen(true)
    expect((await extensionContext(new Map())).state.loadState().fillPresenceViewports).toBe(true)
    onScreen(false)
    expect((await extensionContext(new Map())).state.loadState().fillPresenceViewports).toBe(false)
  })

  it('keeps a touch screen painter turning the fill back on', async () => {
    onScreen(false)
    const store = new Map<string, string>()
    ;(await extensionContext(store)).state.storeGlobalSetting('fillPresenceViewports', true)

    expect((await extensionContext(store)).state.loadState().fillPresenceViewports).toBe(true)
  })
})
