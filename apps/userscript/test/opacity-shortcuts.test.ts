import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ActiveAllianceSurface, activeAllianceSurface } from '../src/alliance-surface.js'
import { installKeyboardShortcuts } from '../src/keyboard-shortcuts.js'
import { getSurfaceAppearance, setState } from '../src/settings.js'
import { DEFAULT_APPEARANCE } from '../src/templates/appearance.js'
import type { PlacedTemplate } from '../src/templates/catalog.js'
import { focusedTemplate } from '../src/templates/nearest.js'
import { setAppearance } from '../src/templates/template-edits.js'

vi.mock('../src/alliance-surface.js', async (original) => ({
  ...(await original<typeof import('../src/alliance-surface.js')>()),
  activeAllianceSurface: vi.fn(() => null),
}))
vi.mock('../src/templates/nearest.js', () => ({ focusedTemplate: vi.fn(() => null) }))
vi.mock('../src/templates/template-edits.js', async (original) => ({
  ...(await original<typeof import('../src/templates/template-edits.js')>()),
  setAppearance: vi.fn(async () => true),
}))

let uninstall: (() => void) | undefined

afterEach(() => {
  uninstall?.()
  uninstall = undefined
  vi.mocked(focusedTemplate).mockReturnValue(null)
  vi.mocked(activeAllianceSurface).mockReturnValue(null)
  vi.mocked(setAppearance).mockClear()
  setState({ appearance: DEFAULT_APPEARANCE, allianceSurfaceAppearances: [] })
})

/** Focus a template that keeps its own pixel settings, or one that uses the defaults. */
const focus = (owns: readonly string[]): void => {
  vi.mocked(focusedTemplate).mockReturnValue({ id: 'focused', owns } as unknown as PlacedTemplate)
}

/** Press a digit key, as the opacity shortcuts' defaults bind them. */
const press = (digit: string): void => {
  uninstall ??= installKeyboardShortcuts('windows-linux')
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: digit, code: `Digit${digit}`, bubbles: true }),
  )
}

describe('opacity shortcuts', () => {
  it("set the focused template's own opacity when it keeps its own pixel settings", () => {
    focus(['pixels'])
    press('2')
    expect(setAppearance).toHaveBeenCalledWith('focused', { opacity: 0.4 })
    expect(getSurfaceAppearance(WORLD_TEMPLATE_SURFACE).opacity).toBe(DEFAULT_APPEARANCE.opacity)
  })

  it('set the default opacity when the focused template uses the defaults', () => {
    focus([])
    press('1')
    expect(setAppearance).not.toHaveBeenCalled()
    expect(getSurfaceAppearance(WORLD_TEMPLATE_SURFACE).opacity).toBe(0.2)
  })

  it('set the default opacity with no template in view', () => {
    press('3')
    expect(getSurfaceAppearance(WORLD_TEMPLATE_SURFACE).opacity).toBe(0.6)
  })

  it("set the open alliance canvas's default opacity, leaving the world's alone", () => {
    const surface = { kind: 'alliance-picture', allianceId: 7 } as const
    vi.mocked(activeAllianceSurface).mockReturnValue({ surface } as ActiveAllianceSurface)
    press('4')
    expect(getSurfaceAppearance(surface).opacity).toBe(0.8)
    expect(getSurfaceAppearance(WORLD_TEMPLATE_SURFACE).opacity).toBe(DEFAULT_APPEARANCE.opacity)
  })
})
