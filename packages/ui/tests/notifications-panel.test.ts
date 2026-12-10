import { mount, tick, unmount } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NotificationsIntent } from '../src/notifications/model.js'
import Notifications from '../src/notifications/Notifications.svelte'
import type { PanelIntent } from '../src/panel/model.js'
import Panel from '../src/panel/Panel.svelte'

const mounted: object[] = []
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((component) => unmount(component)))
  document.body.replaceChildren()
  vi.useRealTimers()
})

describe('notification and panel interactions', () => {
  it.each(['button', 'escape'] as const)(
    'releases panel modality on %s but retains its exit shell',
    async (path) => {
      vi.useFakeTimers()
      const intents: PanelIntent[] = []
      const target = document.body.appendChild(document.createElement('div'))
      mounted.push(
        mount(Panel, {
          target,
          props: {
            model: { view: 'tree', width: 320, minWidth: 280, maxWidth: 400 },
            onIntent: (intent: PanelIntent) => intents.push(intent),
          },
        }),
      )
      await tick()
      ;(target.querySelector('[aria-label="Pop out menu"]') as HTMLButtonElement).click()
      await tick()
      const dialog = target.querySelector('dialog') as HTMLDialogElement
      dialog.style.setProperty('--caelestis-surface-close-duration', '150ms')
      expect(dialog.open).toBe(true)
      if (path === 'escape') {
        // The popout docks once Escape has reached every listener and none of them used it.
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        vi.advanceTimersByTime(0)
      } else (dialog.querySelector('[aria-label="Return to sidebar"]') as HTMLButtonElement).click()
      expect(dialog.open).toBe(false)
      expect(intents).toEqual([
        { type: 'popout', open: true },
        { type: 'popout', open: false },
      ])
      await tick()
      expect(dialog.isConnected).toBe(true)
      vi.advanceTimersByTime(149)
      await tick()
      expect(dialog.isConnected).toBe(true)
      vi.advanceTimersByTime(1)
      await tick()
      expect(dialog.isConnected).toBe(false)
      expect(target.querySelector('[aria-label="Pop out menu"]')).not.toBeNull()
    },
  )

  it('resolves a confirmation once and dismisses the visible toast', async () => {
    const intents: NotificationsIntent[] = []
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(Notifications, {
        target,
        props: {
          model: {
            toasts: [{ id: 'toast', kind: 'warning', message: 'Watch out' }],
            confirm: {
              id: 'confirm',
              title: 'Delete',
              body: 'This cannot be undone.',
              note: 'Permanent.',
              confirmLabel: 'Delete',
            },
          },
          onIntent: (intent: NotificationsIntent) => intents.push(intent),
        },
      }),
    )
    await tick()
    ;(
      target.querySelector('button[aria-label="Dismiss notification"]') as HTMLButtonElement
    ).click()
    const confirm = Array.from(target.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Delete',
    )
    confirm?.click()
    confirm?.click()
    expect(intents).toEqual([
      { type: 'dismiss-toast', id: 'toast' },
      { type: 'resolve-confirm', id: 'confirm', value: true },
    ])
  })

  it('emits resize preview/commit and close through the panel boundary', async () => {
    const intents: PanelIntent[] = []
    const target = document.body.appendChild(document.createElement('div'))
    mounted.push(
      mount(Panel, {
        target,
        props: {
          model: { view: 'tree', width: 320, minWidth: 280, maxWidth: 400 },
          onIntent: (intent: PanelIntent) => intents.push(intent),
        },
      }),
    )
    await tick()
    const resize = target.querySelector('[aria-label="Resize panel"]') as HTMLElement
    resize.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    resize.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }))
    ;(target.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click()
    expect(intents).toEqual([
      { type: 'resize-preview', width: 336 },
      { type: 'resize-commit', width: 336 },
      { type: 'close' },
    ])
  })
})
