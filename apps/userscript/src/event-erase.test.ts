import { afterEach, expect, it, vi } from 'vitest'
import { startEventErase } from './event-erase.js'

vi.mock('./alliance-editor-dom.js', () => ({
  activeAllianceEditorStage: () => null,
  activeAllianceDialog: () => null,
}))

let stop = (): void => {}

afterEach(() => {
  stop()
  localStorage.clear()
  document.body.replaceChildren()
})

/** Wplace's territory event Paint panel, which has no eraser control of its own. */
const openEventPanel = (): HTMLCanvasElement => {
  document.body.innerHTML = `
    <canvas class="maplibregl-canvas" style="cursor: var(--cursor-pencil)"></canvas>
    <div class="paint-arena">
      <div>Green 60/60</div>
      <div class="grid"><button>Cancel</button><button>Paint</button></div>
    </div>`
  return document.querySelector('canvas') as HTMLCanvasElement
}

const eraseButton = (): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Eraser"]')

/** Wplace's saved controls, as its settings write them. */
const bind = (bindings: Record<string, string[]>): void =>
  localStorage.setItem('wplace:controls:v1', JSON.stringify({ bindings }))

it("presses Wplace's eraser key from the event panel, with no switch to turn on", async () => {
  const canvas = openEventPanel()
  stop = startEventErase()
  const button = eraseButton()
  expect(button?.nextElementSibling?.textContent).toBe('CancelPaint')
  expect(button?.getAttribute('aria-pressed')).toBe('false')

  const keys: string[] = []
  document.addEventListener('keydown', (event) => keys.push(event.code))
  button?.click()
  expect(keys).toEqual(['KeyE'])

  // Wplace answers the key by switching its tool, which it shows as the map's cursor.
  canvas.style.cursor = 'var(--cursor-eraser)'
  await Promise.resolve()
  expect(button?.getAttribute('aria-pressed')).toBe('true')
})

it("presses the painter's own eraser key, never one on Paint Hold's", () => {
  bind({ 'paint.eraser': ['MouseBack', 'Shift+Space', 'Shift+X'] })
  openEventPanel()
  stop = startEventErase()
  const keys: KeyboardEvent[] = []
  document.addEventListener('keydown', (event) => keys.push(event))
  eraseButton()?.click()
  expect(keys.map(({ code, key, shiftKey }) => ({ code, key, shiftKey }))).toEqual([
    { code: 'KeyX', key: 'X', shiftKey: true },
  ])
})

it('leaves the event panel as Wplace drew it while switched off, and comes back when on', async () => {
  openEventPanel()
  stop = startEventErase()
  stop()
  expect(eraseButton()).toBeNull()

  // Wplace redraws its panel; nothing of ours follows it while off.
  document.querySelector('.paint-arena .grid')?.append(document.createElement('span'))
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect(eraseButton()).toBeNull()

  stop = startEventErase()
  expect(eraseButton()?.nextElementSibling?.textContent).toBe('CancelPaint')
})

it('hides when only a mouse button erases', () => {
  bind({ 'paint.eraser': ['MouseBack'] })
  openEventPanel()
  stop = startEventErase()
  expect(eraseButton()).toBeNull()
})

it('taps an eraser on Space once Paint Hold is on another key, releasing it at once', () => {
  bind({ 'paint-hold': ['J'], 'paint.eraser': ['Space'] })
  openEventPanel()
  stop = startEventErase()
  const keys: string[] = []
  for (const type of ['keydown', 'keyup'])
    document.addEventListener(type, (event) =>
      keys.push(`${type}:${(event as KeyboardEvent).code}`),
    )
  eraseButton()?.click()
  expect(keys).toEqual(['keydown:Space', 'keyup:Space'])
})
