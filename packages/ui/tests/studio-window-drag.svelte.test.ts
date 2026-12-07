import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it } from 'vitest'
import type { StudioLayout, TemplateStudioIntent } from '../src/studio/model.js'
import TemplateStudio from '../src/studio/TemplateStudio.svelte'
import { studioModel } from './studio-model.js'

const layout: StudioLayout = {
  frames: [
    {
      place: { edge: 'end', x: 56, y: 72 },
      root: { kind: 'tabs', panels: ['effects'], active: 'effects', collapsed: false },
    },
  ],
}

let studio: object | undefined
afterEach(async () => {
  if (studio !== undefined) await unmount(studio)
  studio = undefined
  document.body.replaceChildren()
})

const pointer = (type: string, x: number, y: number, buttons: number) =>
  new PointerEvent(type, {
    bubbles: true,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons,
    clientX: x,
    clientY: y,
  })

it('drops a dragged window where it was when its release never arrived', () => {
  const layouts: StudioLayout[] = []
  studio = mount(TemplateStudio, {
    target: document.body,
    props: {
      model: studioModel({ layout }),
      onIntent: (intent: TemplateStudioIntent) => {
        if (intent.type === 'layout') layouts.push(intent.layout)
      },
    },
  })
  flushSync()
  const header = document.querySelector<HTMLElement>('[data-window] header')
  if (!header) throw new Error('the studio has no window header')

  header.dispatchEvent(pointer('pointerdown', 100, 100, 1))
  window.dispatchEvent(pointer('pointermove', 300, 200, 1))
  flushSync()
  // The button came up somewhere the page never heard; the mouse comes back with none held.
  window.dispatchEvent(pointer('pointermove', 600, 500, 0))
  flushSync()
  window.dispatchEvent(pointer('pointermove', 700, 600, 0))
  flushSync()

  // One drop, and the moves after it no longer carry the window.
  expect(layouts).toHaveLength(1)
  expect(layouts[0]).not.toEqual(layout)
})
