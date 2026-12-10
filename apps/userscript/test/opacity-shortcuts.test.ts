import { WORLD_TEMPLATE_SURFACE } from '@caelestis/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ActiveAllianceSurface, activeAllianceSurface } from '../src/alliance-surface.js'
import { installKeyboardShortcuts } from '../src/keyboard-shortcuts.js'
import { getSurfaceAppearance, setState } from '../src/settings.js'
import { DEFAULT_APPEARANCE } from '../src/templates/appearance.js'
import type { PlacedTemplate } from '../src/templates/catalog.js'
import { focusedTemplate } from '../src/templates/nearest.js'
import { updateAppearance } from '../src/templates/template-edits.js'

vi.mock('../src/alliance-surface.js', async (original) => ({
  ...(await original<typeof import('../src/alliance-surface.js')>()),
  activeAllianceSurface: vi.fn(() => null),
}))
vi.mock('../src/templates/nearest.js', () => ({ focusedTemplate: vi.fn(() => null) }))
vi.mock('../src/templates/template-edits.js', async (original) => ({
  ...(await original<typeof import('../src/templates/template-edits.js')>()),
  updateAppearance: vi.fn(async () => true),
}))

let uninstall: (() => void) | undefined

afterEach(() => {
  uninstall?.()
  uninstall = undefined
  vi.mocked(focusedTemplate).mockReturnValue(null)
  vi.mocked(activeAllianceSurface).mockReturnValue(null)
  vi.mocked(updateAppearance).mockClear()
  setState({ appearance: DEFAULT_APPEARANCE, allianceSurfaceAppearances: [] })
})

const opacityOf = (surface: Parameters<typeof getSurfaceAppearance>[0]): number =>
  getSurfaceAppearance(surface).templateMarker.opacity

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
    const [id, update] = vi.mocked(updateAppearance).mock.calls[0] ?? []
    expect(id).toBe('focused')
    expect(update?.(DEFAULT_APPEARANCE).templateMarker.opacity).toBe(0.4)
    expect(opacityOf(WORLD_TEMPLATE_SURFACE)).toBe(DEFAULT_APPEARANCE.templateMarker.opacity)
  })

  it('set the default opacity when the focused template uses the defaults', () => {
    focus([])
    press('1')
    expect(updateAppearance).not.toHaveBeenCalled()
    expect(opacityOf(WORLD_TEMPLATE_SURFACE)).toBe(0.2)
  })

  it("set the open alliance canvas's default opacity, leaving the world's alone", () => {
    const surface = { kind: 'alliance-picture', allianceId: 7 } as const
    vi.mocked(activeAllianceSurface).mockReturnValue({ surface } as ActiveAllianceSurface)
    press('4')
    expect(opacityOf(surface)).toBe(0.8)
    expect(opacityOf(WORLD_TEMPLATE_SURFACE)).toBe(DEFAULT_APPEARANCE.templateMarker.opacity)
  })
})
