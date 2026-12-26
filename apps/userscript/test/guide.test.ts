import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/*
 * The first-run guide shows once, to a painter who has never run Caelestis, and stays out of
 * everyone else's way. Each `load` is a page load: fresh modules over what's stored.
 */

beforeEach(() => {
  vi.useFakeTimers()
  // Happy DOM lays nothing out, and the guide points only at buttons that show.
  vi.spyOn(Element.prototype, 'checkVisibility').mockReturnValue(true)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40))
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  document.body.replaceChildren()
})

/** Wplace with Paint on screen, or signed out without it, and Caelestis started over it. */
const load = async ({ signedIn = true } = {}) => {
  vi.clearAllTimers()
  vi.resetModules()
  document.body.innerHTML = `<div class="disable-pinch-zoom"><div>
    ${signedIn ? '<button><span class="paint-button-content">Paint</span></button>' : ''}
  </div></div>`
  const guide = await import('../src/ui/guide.js')
  const { worldPanelButton, railContainer } = await import('../src/ui/rail.js')
  const { installLayout, isEditingLayout } = await import('../src/ui/layout.js')
  guide.rememberFirstRun()
  railContainer().append(worldPanelButton())
  installLayout()
  guide.installGuide({ icon: 'layout', label: 'Edit layout' })
  // Any run of Caelestis stores something, such as the list of friends.
  localStorage.setItem('caelestis.friends', '[]')
  await vi.advanceTimersByTimeAsync(10_000)
  return { ...guide, isEditingLayout }
}

const shown = () => document.querySelector('caelestis-guide')
const step = (): string | null => shown()?.model.step ?? null
const act = (type: 'next' | 'skip' | 'edit-layout') =>
  shown()?.dispatchEvent(new CustomEvent('caelestis-guide-intent', { detail: { type } }))

it('takes a new painter from the moon into edit layout, once', async () => {
  const { isEditingLayout } = await load()
  expect(step()).toBe('moon')
  act('next')
  expect(step()).toBe('layout')
  act('edit-layout')
  expect(isEditingLayout()).toBe(true)
  expect(step()).toBeNull()

  await load()
  expect(step()).toBeNull()
})

it('does not interrupt a painter who already uses Caelestis', async () => {
  localStorage.setItem('caelestis.state.v2', '{}')
  await load()
  expect(step()).toBeNull()
})

it('never comes back once skipped', async () => {
  await load()
  act('skip')
  expect(step()).toBeNull()
  await load()
  expect(step()).toBeNull()
})

it('comes back once at the same step after a reload halfway, and not again', async () => {
  await load()
  act('next')
  await load()
  expect(step()).toBe('layout')
  await load()
  expect(step()).toBeNull()
})

it('waits for the painter to sign in and for Wplace’s dialogs to close', async () => {
  await load({ signedIn: false })
  expect(step()).toBeNull()

  await load()
  expect(step()).toBe('moon')
  const dialog = document.body.appendChild(document.createElement('dialog'))
  dialog.setAttribute('open', '')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(step()).toBeNull()
  dialog.remove()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(step()).toBe('moon')
})

it('opens again from Settings for a painter who finished it long ago', async () => {
  localStorage.setItem('caelestis.guide', 'done')
  const { showGuide } = await load()
  expect(step()).toBeNull()
  showGuide()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(step()).toBe('moon')
})
