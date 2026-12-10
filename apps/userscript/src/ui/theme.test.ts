// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { SURFACE_RADIUS } from './metrics.js'
import { applyWplaceTheme } from './theme.js'

const themed = (): HTMLElement => {
  const el = document.createElement('div')
  document.body.append(el)
  applyWplaceTheme(el)
  return el
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

afterEach(() => {
  document.documentElement.removeAttribute('data-game-ui')
  document.documentElement.removeAttribute('data-standard-ui')
  document.documentElement.removeAttribute('data-colorblind-filter')
  document.body.replaceChildren()
})

it('repaints live when data-standard-ui appears and disappears', async () => {
  document.documentElement.setAttribute('data-game-ui', '')
  const el = themed()
  expect(el.dataset.caelestisStyle).toBe('pixel')

  document.documentElement.setAttribute('data-standard-ui', '')
  await flush()
  expect(el.dataset.caelestisStyle).toBe('classic')
  expect(el.style.getPropertyValue('--caelestis-radius')).toBe(SURFACE_RADIUS)

  document.documentElement.removeAttribute('data-standard-ui')
  await flush()
  expect(el.dataset.caelestisStyle).toBe('pixel')
  expect(el.style.getPropertyValue('--caelestis-radius')).toBe('0')
})

const IDENTITY = '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0'
// Wplace's protanopia matrix at full and half strength.
const PROTANOPIA =
  '1 0 0 0 0 0.4788967999999999 0.4769109 0.0441916 0 0 0.5972818 -0.6886920999999999 1.0914096 0 0 0 0 0 1 0'
const PROTANOPIA_HALF =
  '1 0 0 0 0 0.23944839999999995 0.73845545 0.0220958 0 0 0.2986409 -0.34434604999999996 1.0457048 0 0 0 0 0 1 0'

/** Wplace's filter as it renders it, with the matrix its settings produce. */
const wplaceFilter = (values: string): Element => {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<svg><defs><filter id="wplace-colorblind" color-interpolation-filters="linearRGB"><feColorMatrix type="matrix" values="${values}"></feColorMatrix></filter></defs></svg>`,
  )
  return document.querySelector('#wplace-colorblind feColorMatrix')!
}

const shadowThemed = (): ShadowRoot => {
  const el = document.createElement('div')
  const shadow = el.attachShadow({ mode: 'open' })
  document.body.append(el)
  applyWplaceTheme(el)
  return shadow
}

const copiedMatrix = (shadow: ShadowRoot): string | null =>
  shadow.querySelector('#wplace-colorblind feColorMatrix')?.getAttribute('values') ?? null

it("follows Wplace's colour-blind mode and strength live in a shadow root", async () => {
  const matrix = wplaceFilter(IDENTITY)
  const shadow = shadowThemed()
  expect(copiedMatrix(shadow)).toBeNull()

  // Wplace turns a mode on: its root attribute and the matrix change together.
  matrix.setAttribute('values', PROTANOPIA)
  document.documentElement.setAttribute('data-colorblind-filter', '')
  await flush()
  expect(copiedMatrix(shadow)).toBe(PROTANOPIA)
  expect(shadow.host.hasAttribute('data-caelestis-colour-filter')).toBe(true)

  matrix.setAttribute('values', PROTANOPIA_HALF)
  await flush()
  expect(copiedMatrix(shadow)).toBe(PROTANOPIA_HALF)
  expect(shadow.querySelectorAll('#wplace-colorblind')).toHaveLength(1)

  document.documentElement.removeAttribute('data-colorblind-filter')
  await flush()
  expect(copiedMatrix(shadow)).toBeNull()
  expect(shadow.host.hasAttribute('data-caelestis-colour-filter')).toBe(false)
})

it('paints classic when the root lacks data-game-ui', () => {
  const el = themed()
  expect(el.dataset.caelestisStyle).toBe('classic')
  expect(el.style.getPropertyValue('--caelestis-radius')).toBe(SURFACE_RADIUS)
})
