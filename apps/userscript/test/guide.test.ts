import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Stop } from '../src/listeners.js'
import { installGuide, rememberFirstRun, showGuide } from '../src/ui/guide.js'
import { installLayout, isEditingLayout } from '../src/ui/layout.js'
import { railContainer, worldPanelButton } from '../src/ui/rail.js'

/*
 * The first-run guide shows once, to a painter who has never run Caelestis, and stays out of
 * everyone else's way. Each `load` is a page load over what's stored.
 */

let leave: Stop | undefined

beforeEach(() => {
  vi.useFakeTimers()
  // Happy DOM lays nothing out, and the guide points only at buttons that show.
  vi.spyOn(Element.prototype, 'checkVisibility').mockReturnValue(true)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40))
})

afterEach(() => {
  leave?.()
  leave = undefined
  vi.clearAllTimers()
  vi.useRealTimers()
  document.body.replaceChildren()
})

/** Wplace with Paint on screen, or signed out without it, and Caelestis started over it. */
const load = async ({ signedIn = true } = {}) => {
  leave?.()
  document.body.innerHTML = `<div class="disable-pinch-zoom"><div>
    ${signedIn ? '<button><span class="paint-button-content">Paint</span></button>' : ''}
  </div></div>`
  rememberFirstRun()
  railContainer().append(worldPanelButton())
  leave = installGuide({ icon: 'layout', label: 'Edit layout' })
  // Any run of Caelestis stores something, such as the list of friends.
  localStorage.setItem('caelestis.friends', '[]')
  await vi.advanceTimersByTimeAsync(5_000)
}

const shown = () => document.querySelector('caelestis-guide')
const step = (): string | null => shown()?.model.step ?? null
const act = (type: 'next' | 'skip' | 'edit-layout') =>
  shown()?.dispatchEvent(new CustomEvent('caelestis-guide-intent', { detail: { type } }))

it('takes a new painter from the moon into edit layout, once', async () => {
  await load()
  installLayout()
  expect(step()).toBe('moon')
  act('next')
  expect(step()).toBe('layout')
  act('edit-layout')
  expect(isEditingLayout()).toBe(true)
  expect(step()).toBeNull()
  document
    .querySelector('caelestis-edit-layout')
    ?.dispatchEvent(new CustomEvent('caelestis-edit-layout-intent', { detail: { type: 'done' } }))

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
  await load()
  expect(step()).toBeNull()
  showGuide()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(step()).toBe('moon')
})

it('says what a group is for, and leaves the controls it opens alone', async () => {
  const group = ['g-1:w-search,w-leaderboard,c-measure', 'w-search', 'w-leaderboard', 'c-measure']
  localStorage.setItem('caelestis.layouts', JSON.stringify({ version: 1, ids: ['a'] }))
  localStorage.setItem(
    'caelestis.layout.a',
    JSON.stringify({ version: 1, name: 'Mine', stages: { map: { docks: { tr: [group] } } } }),
  )
  await load()
  document
    .querySelector('.disable-pinch-zoom > div')
    ?.insertAdjacentHTML(
      'beforeend',
      '<button data-tooltip="Search"></button><button data-tooltip="Leaderboard"></button>',
    )
  installLayout()
  await vi.advanceTimersByTimeAsync(100)
  document.getElementById('caelestis-group-g-1')?.click()
  showGuide()
  await vi.advanceTimersByTimeAsync(1_000)
  act('next')
  const said = new Map(shown()?.model.buttons.map(({ id, says }) => [id, says]))
  expect(said.get('caelestis-group-g-markers')).toBe('Mark pixels to paint or fix')
  expect(said.get('caelestis-group-g-1')).toBe('Search, Leaderboard +1')
  expect(['w-search', 'w-leaderboard', 'c-measure'].filter((id) => said.has(id))).toEqual([])
})
