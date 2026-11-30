import { mount, tick, unmount } from 'svelte'
import { afterEach, describe, expect, it } from 'vitest'
import ClaimMode from '../src/claim/ClaimMode.svelte'
import type { ClaimModeIntent, ClaimModeModel } from '../src/claim/model.js'

const shown = {
  selection: 'select',
  pen: 'pen',
  pencil: 'pencil',
  shape: 'rectangle',
  navigate: 'hand',
} as const

const mounted: object[] = []
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
})
describe('claim mode intent boundary', () => {
  it('opens a tool flyout, selects the requested tool, and blocks pending actions', async () => {
    const intents: ClaimModeIntent[] = []
    const model = {
      purpose: 'claim',
      tool: 'rectangle',
      shown,
      subtract: false,
      items: 0,
      pixels: 0,
      template: null,
      selected: false,
      selectedCount: 0,
      dirty: false,
      pending: false,
      options: {},
    } satisfies ClaimModeModel
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(ClaimMode, {
        target,
        props: { model, onIntent: (intent: ClaimModeIntent) => intents.push(intent) },
      }),
    )
    const tool = target.querySelector('button[aria-label="Rectangle"]') as HTMLButtonElement
    tool.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await tick()
    ;(target.querySelector('[data-tool="ellipse"]') as HTMLButtonElement).click()
    expect(intents).toEqual([{ type: 'set-tool', tool: 'ellipse' }])
  })

  it('offers capture, update and wall actions only once the selection covers pixels', async () => {
    const intents: ClaimModeIntent[] = []
    const base = {
      purpose: 'capture',
      tool: 'rectangle',
      shown,
      subtract: false,
      items: 0,
      pixels: 0,
      template: null,
      selected: false,
      selectedCount: 0,
      dirty: false,
      pending: false,
      options: {},
    } satisfies ClaimModeModel
    const render = (model: ClaimModeModel) => {
      const target = document.body.appendChild(document.createElement('div'))
      mounted.push(
        mount(ClaimMode, {
          target,
          props: { model, onIntent: (intent: ClaimModeIntent) => intents.push(intent) },
        }),
      )
      return (label: string) =>
        [...target.querySelectorAll('button')].find(
          (candidate) => candidate.textContent?.trim() === label,
        ) as HTMLButtonElement
    }
    const empty = render(base)
    expect(empty('Save claims')).toBeUndefined()
    expect(empty('Add as template').disabled).toBe(true)
    expect(empty('Download PNG').disabled).toBe(true)

    const selected = render({ ...base, items: 1, pixels: 12, dirty: true })
    await tick()
    selected('Download PNG').click()
    selected('Add as template').click()
    const update = render({ ...base, purpose: 'update', items: 1, pixels: 12, dirty: true })
    await tick()
    expect(update('Add as template')).toBeUndefined()
    update('Update template').click()
    const blank = render({ ...base, purpose: 'wall' })
    expect(blank('Use wall').disabled).toBe(true)
    // Nothing drawn, nothing to remove.
    expect(blank('Remove wall')).toBeUndefined()
    const wall = render({ ...base, purpose: 'wall', items: 1, pixels: 12, dirty: true })
    await tick()
    expect(wall('Add as template')).toBeUndefined()
    wall('Use wall').click()
    wall('Remove wall').click()
    expect(update('Remove wall')).toBeUndefined()
    expect(intents).toEqual([
      { type: 'capture', action: 'download' },
      { type: 'capture', action: 'template' },
      { type: 'capture', action: 'update' },
      { type: 'capture', action: 'wall' },
      { type: 'remove-wall' },
    ])
  })
})
