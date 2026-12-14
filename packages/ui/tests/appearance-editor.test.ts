import { mount, tick, unmount } from 'svelte'
import { afterEach, describe, expect, it } from 'vitest'
import AppearanceEditor from '../src/appearance/AppearanceEditor.svelte'
import type { AppearanceEditorIntent, AppearanceEditorModel } from '../src/appearance/model.js'
import { type Appearance, DEFAULT_APPEARANCE } from '../src/appearance/values.js'

const mounted: object[] = []
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
})

/**
 * Mounts the editor with one template marker Opacity slider: a template's own menu, or with
 * `variant: 'defaults'` the panel's page.
 */
const render = async (
  pixelsOwned: boolean,
  values: Appearance = DEFAULT_APPEARANCE,
  variant: AppearanceEditorModel['variant'] = 'overlay',
) => {
  const intents: AppearanceEditorIntent[] = []
  const model = {
    variant,
    values,
    defaults: DEFAULT_APPEARANCE,
    sliders: [
      {
        kind: 'template',
        key: 'opacity',
        label: 'Opacity',
        value: 0.5,
        defaultValue: 1,
        min: 0,
        max: 1,
        step: 0.1,
        format: 'percent',
      },
    ],
    pixelPresets: [],
    colourPresets: [],
    palette: [],
    onlySelectedColour: false,
    paintOpen: false,
    groups: { pixels: { owned: pixelsOwned }, markers: { owned: true }, colours: { owned: true } },
  } satisfies AppearanceEditorModel
  const target = document.body.appendChild(document.createElement('div'))
  mounted.push(
    mount(AppearanceEditor, {
      target,
      props: { model, onIntent: (intent: AppearanceEditorIntent) => intents.push(intent) },
    }),
  )
  await tick()
  const find = <Element extends HTMLElement>(selector: string) =>
    target.querySelector(selector) as Element
  const button = (text: string) =>
    [...target.querySelectorAll('button')].find((one) => one.textContent?.trim().startsWith(text))
  return { intents, target, find, button }
}

describe('appearance editor intent boundary', () => {
  it('previews every slider move and commits once when the drag ends', async () => {
    const { intents, find, button } = await render(true)
    button('Fill and outline')?.click()
    await tick()
    const slider = find<HTMLInputElement>('input[aria-label="Opacity"]')
    for (const value of ['0.6', '0.7']) {
      slider.value = value
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    }
    slider.dispatchEvent(new Event('change', { bubbles: true }))
    slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    expect(intents).toEqual([
      { type: 'preview-marker', kind: 'template', key: 'opacity', value: 0.6 },
      { type: 'preview-marker', kind: 'template', key: 'opacity', value: 0.7 },
      { type: 'commit-marker', kind: 'template', key: 'opacity', value: 0.7 },
    ])
  })

  it('locks a group that follows the defaults and asks to take it over', async () => {
    const { intents, find, button } = await render(false)
    button('Fill and outline')?.click()
    await tick()
    const slider = find<HTMLInputElement>('input[aria-label="Opacity"]')
    const useDefaults = find<HTMLInputElement>('input[aria-label="Use default template markers"]')
    // Happy DOM leaves :disabled off controls a disabled fieldset disables, as browsers apply it.
    expect(slider.matches('fieldset:disabled *')).toBe(true)
    expect(useDefaults.checked).toBe(true)
    useDefaults.click()
    expect(intents).toEqual([{ type: 'set-group-owned', group: 'pixels', owned: true }])
  })

  // Proves: a unit choice asks the host to convert rather than setting the unit bare, which would
  // change the marker's size on screen.
  it('asks for a unit switch, which the host converts', async () => {
    const { intents, button } = await render(true)
    button('Screen pixels')?.click()
    expect(intents).toEqual([
      { type: 'set-marker-unit', kind: 'template', key: 'unit', value: 'screen' },
    ])
  })

  // Proves: a kind's header switch turns it on and opens its group, and the group's reset puts
  // its whole style and switch back, greyed out once nothing differs.
  it('switches a kind from its header and resets its whole group', async () => {
    const changed = {
      ...DEFAULT_APPEARANCE,
      mismatchMarker: { ...DEFAULT_APPEARANCE.mismatchMarker, shape: 'star' as const },
    }
    const { intents, find } = await render(true, changed, 'defaults')
    const toggle = find<HTMLInputElement>('input[aria-label="Mark mismatched pixels"]')
    const mismatch = toggle.closest('section') as HTMLElement
    expect(mismatch.querySelector('.acc')?.getAttribute('data-open')).toBe('false')
    toggle.click()
    await tick()
    expect(mismatch.querySelector('.acc')?.getAttribute('data-open')).toBe('true')
    const reset = find<HTMLButtonElement>(
      'button[aria-label="Reset all mismatch markers settings"]',
    )
    expect(reset.disabled).toBe(false)
    reset.click()
    expect(intents.filter(({ type }) => type !== 'layout')).toEqual([
      { type: 'set-boolean', key: 'markMismatch', value: true },
      {
        type: 'reset-marker',
        kind: 'mismatch',
        style: DEFAULT_APPEARANCE.mismatchMarker,
        on: false,
      },
    ])
    const target = find<HTMLButtonElement>('button[aria-label="Reset all target markers settings"]')
    expect(target.disabled).toBe(true)
  })

  // Proves: a template's own menu keeps only Use defaults in its headings; a kind's switch leads
  // its group's body, and turning it off leaves the group open around it.
  it('puts a kind switch inside its group in a template menu', async () => {
    const { intents, find } = await render(true)
    const toggle = find<HTMLInputElement>('input[aria-label="Mark mismatched pixels"]')
    const mismatch = toggle.closest('section') as HTMLElement
    expect(toggle.closest('.section')).toBeNull()
    expect(mismatch.querySelector('.section button[aria-label^="Reset all"]')).toBeNull()
    toggle.click()
    await tick()
    expect(intents).toEqual([{ type: 'set-boolean', key: 'markMismatch', value: true }])
    expect(mismatch.querySelector('.acc')?.getAttribute('data-open')).toBe('false')
  })
})
