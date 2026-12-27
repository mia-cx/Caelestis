// @vitest-environment happy-dom
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExportPlan, ExportSettings } from './export.ts'

// Happy DOM has neither a canvas to measure text on nor WebGL for the street map.
vi.mock('./basemap.ts', () => ({
  BACKGROUNDS: {},
  MAX_STREET_MAP: 16_384,
  planCredit: () => ({ height: 18, draw: () => undefined }),
}))

/** Every measurement the panel asked for, to answer one by one. */
let measurements: { settings: ExportSettings; settle: PromiseWithResolvers<number> }[] = []
vi.mock('./measure.ts', () => ({
  measureFile(asked: { settings: ExportSettings }) {
    // As a worker takes it, which refuses what can't be copied.
    const { settings } = structuredClone(asked)
    const settle = Promise.withResolvers<number>()
    measurements.push({ settings, settle })
    return settle.promise
  },
}))

import ExportPanel, { framingBeside } from './ExportPanel.svelte'
import { type Rect, screenRect } from './export.ts'
import { type ExportPreset, parseExportLink } from './export-link.ts'
import type { Player, View } from './player.ts'

const COMMON =
  'export=1&crop=100,200,364,333&t=2026-12-15T10:00Z&level=0&scale=2&timestamp=true&street=false&greyscale=false&theme=night'
const ANIMATED = `${COMMON}&end=2026-12-15T12:00Z&fps=24&flash=true`
const NOW = Date.UTC(2026, 11, 20)

/** The player's answer for a small area: full detail alone, up to 8×, and each format's rates. */
function exportPlan({ area, format, scale, level }: ExportSettings): ExportPlan {
  const [width, height] = [area.x[1] - area.x[0], area.y[1] - area.y[0]]
  const rates = [5, 10, 12, 15, 20, 24, 25, 30, 48, 50, 60, 120]
  return {
    samples: area,
    levels: [{ level: 0, width, height }],
    scales: [1, 2, 3, 4, 5, 6, 7, 8],
    fps: rates.filter((rate) => rate <= (format === 'gif' ? 50 : format === 'mp4' ? 120 : 60)),
    width: width * scale,
    height: height * scale,
    frames: 1,
    seconds: 0,
    error: level === 0 ? null : 'level',
  }
}

/** Has the browser encode these codecs, by how their names start. */
function encoding(...codecs: string[]) {
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('VideoEncoder', {
    isConfigSupported: async ({ codec }: { codec: string }) => ({
      supported: codecs.some((name) => codec.startsWith(name)),
    }),
  })
}

let panel: ReturnType<typeof mount> | undefined
afterEach(async () => {
  if (panel) await unmount(panel)
  panel = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function open(link?: string) {
  measurements = []
  const preset = link === undefined ? undefined : parseExportLink(new URLSearchParams(link))
  if (link !== undefined && !preset) throw new Error('not an export link')
  const props = $state({
    player: { exportPlan, cancelExport() {} } as unknown as Player,
    view: {
      sources: ['/live'],
      zoom: 14,
      t: NOW,
      newest: NOW,
      window: [Date.UTC(2025, 7, 9), NOW],
    } as unknown as View,
    look: { theme: 'night' as const, greyscale: false },
    street: true,
    flashes: false,
    theme: 'night' as const,
    rect: (preset?.rect ?? { x: [0, 10], y: [0, 10] }) as Rect,
    anchor: { left: 0, top: 0, width: 10, height: 10 },
    size: { width: 1400, height: 824 },
    preset: preset as ExportPreset | undefined,
    onClose() {},
  })
  panel = mount(ExportPanel, { target: document.body, props })
  await vi.waitFor(() => flushSync())
  await new Promise((done) => setTimeout(done))
  flushSync()
  return props
}

const picked = () =>
  [...document.querySelectorAll('[role="radio"][aria-checked="true"]')].map((each) =>
    each.textContent?.trim(),
  )
const value = (id: string) =>
  document.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)?.value
const switches = () =>
  Object.fromEntries(
    [...document.querySelectorAll('label.switch')].map((each) => [
      each.textContent?.trim(),
      each.querySelector('input')?.checked,
    ]),
  )
const lines = () => [...document.querySelectorAll('[role="alert"]')].map((each) => each.textContent)
const download = () => document.querySelector<HTMLButtonElement>('button.primary')
const pick = (name: string) => {
  const radio = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (each) => each.textContent?.trim() === name,
  )
  if (!radio) throw new Error(`no ${name}`)
  radio.click()
  flushSync()
}

describe('the panel a link fills in', () => {
  it('shows an image as asked for', async () => {
    await open(`${COMMON}&format=webp`)
    expect(picked()).toEqual(['Download', 'Image', 'WebP'])
    expect(value('export-at')).toBe('2026-12-15T10:00')
    expect(value('export-scale')).toBe('2')
    expect(switches()).toEqual({ Timestamp: true, 'Street map': false })
    expect(lines()).toEqual([])
    expect(download()?.textContent).toBe('Download WebP')
  })

  it('shows a reversed MP4 at a speed, From after To', async () => {
    encoding('avc', 'hvc')
    await open(`${ANIMATED}&format=mp4&reverse=true&multiplier=3600&codec=hevc&quality=medium`)
    expect(picked()).toEqual(['Download', 'Timelapse', 'MP4', 'Speed', 'H.265'])
    expect([value('export-from'), value('export-to')]).toEqual([
      '2026-12-15T12:00',
      '2026-12-15T10:00',
    ])
    expect([value('export-amount'), value('export-fps'), value('export-quality')]).toEqual([
      '3600',
      '24',
      'medium',
    ])
    expect(switches()).toEqual({ Timestamp: true, 'Flash changes': true, 'Street map': false })
    expect(lines()).toEqual([])
  })

  it('keeps what the visitor changes as the selection moves and the format switches', async () => {
    const props = await open(`${ANIMATED}&format=awebp&seconds=7.5&loops=false&tight=true`)
    expect(switches()).toMatchObject({ Loop: false, 'High compression': true })
    const amount = document.querySelector<HTMLInputElement>('#export-amount')
    if (!amount) throw new Error('no length')
    expect(amount.value).toBe('7.5')
    amount.value = '4'
    amount.dispatchEvent(new Event('change'))
    props.rect = { x: [500, 501], y: [500, 501] }
    pick('GIF')
    pick('WebP')
    expect(value('export-amount')).toBe('4')
    expect(value('export-scale')).toBe('2')
    expect(switches()).toMatchObject({ Loop: false, 'High compression': true })
  })

  it('offers another format where the browser makes no MP4s, never another file unasked', async () => {
    encoding()
    await open(`${ANIMATED}&format=mp4&seconds=10&codec=avc&quality=high`)
    expect(lines()).toEqual(['This browser can’t make MP4s. Choose another format.'])
    expect(download()?.disabled).toBe(true)
    // None of the formats is picked, so Tab has to reach the first.
    expect(
      document.querySelector('[aria-label="Format"] [tabindex="0"]')?.textContent?.trim(),
    ).toBe('APNG')
    pick('GIF')
    expect(lines()).toEqual([])
    expect(download()?.textContent).toBe('Download GIF')
    expect(download()?.disabled).toBe(false)
  })

  it('offers another codec where the browser lacks the one asked for', async () => {
    encoding('avc')
    await open(`${ANIMATED}&format=mp4&seconds=10&codec=av1&quality=high`)
    expect(lines()).toEqual(['This browser can’t make AV1 videos. Choose another codec.'])
    expect(download()?.disabled).toBe(true)
    pick('H.264')
    expect(lines()).toEqual([])
    expect(download()?.disabled).toBe(false)
  })

  it('says which settings the area or format has no room for', async () => {
    const link = ANIMATED.replace('level=0&scale=2', 'level=3&scale=20').replace('fps=24', 'fps=60')
    await open(`${link}&format=gif&seconds=10&loops=true`)
    expect(lines()).toEqual([
      '1/8 isn’t available for this area and format.',
      '20× isn’t available for this area and format.',
      '60 fps isn’t available for this area and format.',
    ])
    expect([value('export-level'), value('export-scale'), value('export-fps')]).toEqual([
      '0',
      '8',
      '50',
    ])
  })

  it('says where the archive starts and ends for a range past both', async () => {
    const link = ANIMATED.replace('t=2026-12-15', 't=2024-01-01').replace('end=2026', 'end=2027')
    await open(`${link}&format=gif&seconds=10&loops=true`)
    expect(lines()).toEqual([
      'The archive starts at 2025-08-09 00:00 UTC.',
      'The archive ends at 2026-12-20 00:00 UTC.',
    ])
  })

  it('opens on Share without a link', async () => {
    await open()
    expect(picked()).toEqual(['Share', 'Image'])
  })
})

describe('the size of the file', () => {
  const said = () => {
    const nodes = [...(document.querySelector('footer p.label')?.childNodes ?? [])]
    const lastLine = nodes.slice(nodes.findLastIndex((node) => node.nodeName === 'BR') + 1)
    // Comments are Svelte's own marks.
    const text = lastLine
      .filter((node) => node.nodeType !== Node.COMMENT_NODE)
      .map((node) => node.textContent)
    return text.join('').replace(/\s+/g, ' ').trim()
  }
  const link = `${ANIMATED}&format=apng&seconds=10&loops=true`
  const asked = (count: number) => vi.waitFor(() => expect(measurements).toHaveLength(count))
  const answer = async (n: number, bytes: number) => {
    measurements[n].settle.resolve(bytes)
    await new Promise((done) => setTimeout(done))
    flushSync()
  }

  it('joins the dimensions once measured', async () => {
    await open(link)
    expect(said()).toBe('528 × 266 px')
    await asked(1)
    await answer(0, 43_400_000)
    expect(said()).toBe('528 × 266 px · about 43 MB')
  })

  it('is never that of earlier settings', async () => {
    await open(link)
    await asked(1)
    pick('GIF')
    await answer(0, 43_400_000)
    expect(said()).toBe('528 × 266 px')
    await asked(2)
    expect(measurements[1].settings.format).toBe('gif')
    await answer(1, 5_000_000)
    expect(said()).toBe('528 × 266 px · about 5.0 MB')
    pick('APNG')
    expect(said()).toBe('528 × 266 px')
  })

  it('stays out when it can’t be measured', async () => {
    await open(link)
    await asked(1)
    measurements[0].settle.reject(new Error('offline'))
    await new Promise((done) => setTimeout(done))
    flushSync()
    expect(said()).toBe('528 × 266 px')
    expect(lines()).toEqual([])
    expect(download()?.disabled).toBe(false)
  })
})

describe('the view a filled-in panel opens on', () => {
  const crops: [string, Rect][] = [
    ['a small drawing', { x: [1_036_921, 1_037_185], y: [704_489, 704_622] }],
    ['a pixel', { x: [1_000_000, 1_000_001], y: [900_000, 900_001] }],
    ['a country', { x: [1_000_000, 1_060_000], y: [650_000, 710_000] }],
  ]
  it.each(crops)('shows all of %s, beside the panel or above the sheet', (_, rect) => {
    vi.stubGlobal('innerHeight', 900)
    const beside = screenRect(framingBeside(rect, { width: 1400, height: 824 }), rect, {
      width: 1400,
      height: 824,
    })
    expect(Math.min(beside.left, beside.top - 64)).toBeGreaterThanOrEqual(0)
    // The panel is 296 px wide, 12 px from the window's edge and from the selection.
    expect(beside.left + beside.width).toBeLessThanOrEqual(1400 - 296 - 2 * 12)
    expect(beside.top + beside.height).toBeLessThanOrEqual(824)

    vi.stubGlobal('innerHeight', 844)
    const above = screenRect(framingBeside(rect, { width: 390, height: 704 }), rect, {
      width: 390,
      height: 704,
    })
    expect(Math.min(above.left, above.top - 64)).toBeGreaterThanOrEqual(0)
    expect(above.left + above.width).toBeLessThanOrEqual(390)
    // The sheet takes 60% of the window's height, 12 px above the control bar.
    expect(above.top + above.height).toBeLessThanOrEqual(704 - 0.6 * 844 - 12)
  })
})
