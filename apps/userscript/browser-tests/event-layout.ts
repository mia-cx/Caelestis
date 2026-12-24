import type { LayoutDocument } from '@caelestis/shared'
import { registerCaelestisUi } from '@caelestis/ui/elements'
import { startChargeForecast } from '../src/ui/charge-forecast.js'
import { installLayout, openEditLayout } from '../src/ui/layout.js'
import { observeCharges } from '../src/wplace-charges.js'

type BrowserInput = { readonly x: number; readonly y: number } | { readonly key: string }

declare const browserInput: (input: BrowserInput) => Promise<void>

const LAYOUT_ID = '01000000-0000-7000-8000-000000000000'

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve())
  })
const settle = async () => {
  for (let frame = 0; frame < 5; frame++) await nextFrame()
}
const check = (what: string, passed: boolean) => {
  if (!passed) throw new Error(`Event layout: ${what}`)
}

/** Wplace's map with Paint, and the event's row and village button above it in a shadow root. */
const mountPage = () => {
  const style = document.createElement('style')
  style.textContent = `html, body { margin: 0; height: 100%; overflow: hidden }
.disable-pinch-zoom { position: absolute; inset: 0 }
.absolute { position: absolute; bottom: 12px; left: 50%; translate: -50% }
.btn-lg { inline-size: 240px; block-size: 56px }`
  document.head.append(style)
  const stage = document.createElement('div')
  stage.className = 'disable-pinch-zoom'
  stage.innerHTML = `<div class="absolute left-1/2 -translate-x-1/2">
    <button class="btn-primary btn-lg"><span class="paint-button-content">Paint</span></button></div>`
  const event = document.createElement('div')
  event.id = 'christmas-album'
  const root = event.attachShadow({ mode: 'open' })
  root.innerHTML = `<style>
    :host { position: fixed; inset: 0 auto auto 0; z-index: 20 }
    [hidden] { display: none !important }
    main { position: fixed; inset: 0; pointer-events: none }
    nav, #home { position: absolute; bottom: 88px; left: 50%; translate: -50% 0; pointer-events: auto }
    nav { display: flex; align-items: flex-end; gap: 12px; filter: drop-shadow(0 4px black) }
    nav button { position: relative; inline-size: 110px; block-size: 60px; padding: 0; border: 0 }
    .icon { position: absolute; top: -30px; left: 40px; inline-size: 30px; block-size: 40px }
    #home { inline-size: 180px; block-size: 50px }
  </style>
  <main>
    <nav id="nav">
      <button><span id="open-albums">Album</span></button>
      <button id="open-packs"><i class="icon"></i>Packs</button>
      <button><span id="open-wagers">Challenges</span></button>
      <button id="help">?</button>
    </nav>
    <div id="choose" hidden></div>
    <button id="home" hidden>My village</button>
  </main>`
  document.body.append(stage, event)
  const find = (selector: string) => {
    const el = root.querySelector<HTMLElement>(selector)
    if (el === null) throw new Error(`Event layout: fixture lacks ${selector}`)
    return el
  }
  const [row, packs, home] = [find('#nav'), find('#open-packs'), find('#home')]
  /** The painter's village enters or leaves the screen, and the browser would paint next. */
  const showVillage = async (shown: boolean) => {
    row.hidden = !shown
    home.hidden = shown
    await Promise.resolve()
  }
  return { event, packs, icon: find('.icon'), help: find('#help'), home, showVillage }
}

/** Start Caelestis's layout and countdown on that page, with `map` as the saved layout's map. */
const start = async (map: LayoutDocument['stages'][string]) => {
  const page = mountPage()
  const stored = new Map([
    [
      `caelestis.layout.${LAYOUT_ID}`,
      JSON.stringify({ version: 1, name: 'Event', stages: { map } }),
    ],
    ['caelestis.layouts', JSON.stringify({ version: 1, ids: [LAYOUT_ID] })],
    ['caelestis.local.active-layout', LAYOUT_ID],
  ])
  Object.assign(globalThis, {
    GM_getValue: (key: string) => stored.get(key) ?? null,
    GM_setValue: (key: string, value: string) => stored.set(key, value),
    GM_deleteValue: (key: string) => stored.delete(key),
    GM_listValues: () => [...stored.keys()],
  })
  registerCaelestisUi()
  observeCharges({ count: 10, max: 60, cooldownMs: 30_000 }, Date.now())
  startChargeForecast()
  installLayout()
  await settle()
  const countdown = document.getElementById('caelestis-charge-forecast')
  const paint = document.querySelector('.btn-lg')
  if (countdown === null || paint === null) throw new Error('Event layout: nothing to place')
  return { ...page, countdown, paint }
}

const top = (el: Element) => el.getBoundingClientRect().top
const bottom = (el: Element) => el.getBoundingClientRect().bottom

/**
 * Browser contract: with the event's buttons where Wplace draws them, the countdown clears their
 * icons and holds still as the painter's village comes and goes, and returns to Paint with them gone.
 */
export const runEventCountdownContract = async () => {
  const { event, icon, home, countdown, paint, showVillage } = await start({})
  const cleared = top(countdown)
  check('the countdown covers the event row', bottom(countdown) <= top(icon))
  await showVillage(false)
  check('the countdown moved with the village', top(countdown) === cleared)
  check('the countdown covers the village button', bottom(countdown) <= top(home))
  event.remove()
  await settle()
  check('the countdown stayed up after the event', top(paint) - bottom(countdown) === 6)
  return { cleared }
}

/**
 * Browser contract: buttons the painter moved are at their spot the moment Wplace shows them, still
 * take Wplace's own clicks, and leave edit layout with the event. A countdown the painter placed
 * stays put throughout.
 */
export const runEventPlacementContract = async () => {
  const spot = (dx: number, dy: number) => ({ corner: 'tl' as const, dx, dy })
  const { event, packs, help, home, countdown, showVillage } = await start({
    floating: {
      'w-event-packs': spot(200, 100),
      'w-event-village': spot(400, 100),
      'c-countdown': spot(300, 700),
    },
    hidden: ['w-event-help'],
  })
  const at = (el: Element) => {
    const { x, y } = el.getBoundingClientRect()
    return `${Math.round(x)},${Math.round(y)}`
  }
  // Packs keeps its icon, 30px above the button, inside its spot.
  check(`Packs is at ${at(packs)}`, at(packs) === '200,130')
  check('Help is still shown', !help.checkVisibility())
  await showVillage(false)
  check(`My village first showed at ${at(home)}`, at(home) === '400,100')
  await showVillage(true)
  check(`Packs came back at ${at(packs)}`, at(packs) === '200,130')
  check(`the placed countdown moved to ${at(countdown)}`, at(countdown) === '300,700')

  let clicks = 0
  packs.addEventListener('click', () => clicks++)
  await browserInput({ x: 255, y: 160 })
  check('a click on the moved button did not reach it', clicks === 1)

  openEditLayout()
  await settle()
  const model = () => {
    const editor = document.querySelector('caelestis-edit-layout')
    if (editor === null) throw new Error('Event layout: edit layout has no overlay')
    const ids = [...editor.model.items, ...editor.model.hidden].map(({ id }) => id)
    return ids.filter((id) => id.startsWith('w-event')).sort()
  }
  const during = model().join(' ')
  check(
    `edit layout offers ${during}`,
    during === 'w-event-album w-event-challenges w-event-help w-event-packs',
  )
  event.remove()
  await settle()
  check(`edit layout still offers ${model()} after the event`, model().length === 0)
  return { clicks }
}

Object.assign(window, { runEventCountdownContract, runEventPlacementContract })
