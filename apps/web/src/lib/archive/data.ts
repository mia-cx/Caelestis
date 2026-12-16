import { ARCHIVE_URL } from '#lib/site.js'

/** A real frame captured from the Wplace archive for Kyoto (lat 35.0116, lng 135.7681, zoom 12). */
export interface ArchiveFrame {
  readonly id: string
  readonly src: string
  /** UTC timestamp formatted as archive permalinks accept it (`YYYY-MM-DDTHH:MMZ`). */
  readonly timestamp: string
  /** Compact UTC readout matching the player's fixed-width playhead clock. */
  readonly utcLabel: string
  /** Short date for timeline ticks. */
  readonly tickLabel: string
  /** Whether this frame comes from historic daily snapshots (Eralyon) or the live archive. */
  readonly source: 'history' | 'live'
  readonly alt: string
}

export interface Spot {
  readonly lat: number
  readonly lng: number
  readonly zoom?: number
}

export interface FeaturedSpot {
  readonly id: string
  readonly name: string
  readonly detail: string
  readonly spot?: Spot
}

export interface MapModeInfo {
  readonly id: 'timelapse' | 'activity' | 'contested'
  readonly name: string
  readonly summary: string
  readonly detail: string
  readonly images: { readonly night: string; readonly day: string }
  readonly usesHeatmap: boolean
}

export interface ShortcutRow {
  readonly keys: readonly string[]
  readonly action: string
}

export const KYOTO_SPOT: Required<Spot> = {
  lat: 35.0116,
  lng: 135.7681,
  zoom: 12,
}

export const ERALYON_CREDIT = {
  name: 'Wplace Daily Archives',
  url: 'https://wplace.eralyon.net',
  maintainer: 'Hugi-R',
  maintainerUrl: 'https://github.com/Hugi-R/wplace-daily-archives',
} as const

export const KYOTO_FRAMES: readonly ArchiveFrame[] = [
  {
    id: '2025-08-10',
    src: '/archive/frames/kyoto-01.webp',
    timestamp: '2025-08-10T22:00Z',
    utcLabel: '2025-08-10 22:00 UTC',
    tickLabel: 'Aug 2025',
    source: 'history',
    alt: 'Wplace canvas over Kyoto on 10 August 2025: early scattered sprites on mostly unpainted dark canvas.',
  },
  {
    id: '2025-08-28',
    src: '/archive/frames/kyoto-02.webp',
    timestamp: '2025-08-28T22:00Z',
    utcLabel: '2025-08-28 22:00 UTC',
    tickLabel: 'Late Aug',
    source: 'history',
    alt: 'Wplace canvas over Kyoto on 28 August 2025: purple central street grid, green river corridor, and larger pixel artworks emerging.',
  },
  {
    id: '2025-09-25',
    src: '/archive/frames/kyoto-03.webp',
    timestamp: '2025-09-25T22:00Z',
    utcLabel: '2025-09-25 22:00 UTC',
    tickLabel: 'Sep 2025',
    source: 'history',
    alt: 'Wplace canvas over Kyoto on 25 September 2025: green northern hills, blue eastern edge, and yellow lower blocks filling the gaps.',
  },
  {
    id: '2025-10-15',
    src: '/archive/frames/kyoto-04.webp',
    timestamp: '2025-10-15T22:00Z',
    utcLabel: '2025-10-15 22:00 UTC',
    tickLabel: 'Oct 2025',
    source: 'history',
    alt: 'Wplace canvas over Kyoto on 15 October 2025: nearly the full frame covered in dense pixel art across every ward.',
  },
  {
    id: '2025-12-15',
    src: '/archive/frames/kyoto-05.webp',
    timestamp: '2025-12-15T22:00Z',
    utcLabel: '2025-12-15 22:00 UTC',
    tickLabel: 'Dec 2025',
    source: 'history',
    alt: 'Wplace canvas over Kyoto on 15 December 2025: completed palace block inside the purple grid and new large figures along the eastern side.',
  },
  {
    id: '2026-12-16',
    src: '/archive/frames/kyoto-06.webp',
    timestamp: '2026-12-16T14:00Z',
    utcLabel: '2026-12-16 14:00 UTC',
    tickLabel: 'Dec 2026',
    source: 'live',
    alt: 'Wplace canvas over Kyoto on 16 December 2026 from the live archive: refreshed artwork layered over earlier pieces across the city.',
  },
] as const

export const FEATURED_SPOTS: readonly FeaturedSpot[] = [
  {
    id: 'world',
    name: 'Whole world',
    detail: 'Opens on your country, or the full map',
  },
  {
    id: 'kyoto',
    name: 'Kyoto',
    detail: '35.0116, 135.7681',
    spot: { lat: 35.0116, lng: 135.7681, zoom: 12 },
  },
  {
    id: 'tokyo',
    name: 'Tokyo',
    detail: '35.6762, 139.6503',
    spot: { lat: 35.6762, lng: 139.6503, zoom: 12 },
  },
  {
    id: 'paris',
    name: 'Paris',
    detail: '48.8566, 2.3522',
    spot: { lat: 48.8566, lng: 2.3522, zoom: 12 },
  },
  {
    id: 'amsterdam',
    name: 'Amsterdam',
    detail: '52.3676, 4.9041',
    spot: { lat: 52.3676, lng: 4.9041, zoom: 12 },
  },
] as const

export const MAP_MODES: readonly MapModeInfo[] = [
  {
    id: 'timelapse',
    name: 'Timelapse',
    summary: 'The canvas as painted.',
    detail:
      'Watch pixel art appear, change, and layer over time. Toggle the street map in colour or greyscale underneath, dim the art with the opacity slider to see geography, or press U for a clean unobstructed view.',
    images: {
      night: '/archive/modes/timelapse.webp',
      day: '/archive/modes/timelapse.webp',
    },
    usesHeatmap: false,
  },
  {
    id: 'activity',
    name: 'Activity',
    summary: 'Where the canvas changes most.',
    detail:
      'Spot active cities, fresh murals, and sudden bursts of painting across 24 hours, 7 days, 30 days, or the whole archive. Adjust heatmap opacity to keep the art readable underneath.',
    images: {
      night: '/archive/modes/activity.webp',
      day: '/archive/modes/activity-day.webp',
    },
    usesHeatmap: true,
  },
  {
    id: 'contested',
    name: 'Contested',
    summary: 'Pixels painted over again and again.',
    detail:
      'Separate sustained back-and-forth battles from normal progress. Highlights repeatedly overwritten coordinates over the same 24 h, 7 d, 30 d, or All windows.',
    images: {
      night: '/archive/modes/contested.webp',
      day: '/archive/modes/contested-day.webp',
    },
    usesHeatmap: true,
  },
] as const

export const HEAT_WINDOWS = ['24 h', '7 d', '30 d', 'All'] as const

export const SHORTCUTS: readonly ShortcutRow[] = [
  { keys: ['Space'], action: 'Play forward or pause (Shift+Space plays backward)' },
  { keys: ['J', 'K', 'L'], action: 'Play backward, pause, or play forward' },
  { keys: ['[', ']'], action: 'Step playback speed slower or faster' },
  { keys: ['+', '-', '0'], action: 'Zoom the focused timeline around the playhead, or fit all' },
  { keys: ['H'], action: 'Cycle map mode (Timelapse, Activity, Contested)' },
  { keys: ['B'], action: 'Toggle the street map' },
  { keys: ['G'], action: 'Toggle the Wplace tile grid' },
  { keys: ['U'], action: 'Hide or restore all controls (clean view)' },
] as const

const NUMBER = String.raw`[-+]?\d+(?:\.\d+)?`
const PAIR = new RegExp(
  String.raw`^(${NUMBER})\s*°?\s*([NS])?\s*[,;\s]\s*(${NUMBER})\s*°?\s*([EW])?$`,
  'i',
)
const OSM_HASH = new RegExp(`map=(${NUMBER})/(${NUMBER})/(${NUMBER})`)
const GOOGLE_AT = new RegExp(`@(${NUMBER}),(${NUMBER}),(${NUMBER})z`)
const DEFAULT_ZOOM = 14.5

function roundCoord(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)))
}

function validSpot(lat: number | undefined, lng: number | undefined, zoom?: number): Spot | undefined {
  if (lat === undefined || lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return undefined
  }
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined
  return zoom !== undefined && Number.isFinite(zoom) ? { lat, lng, zoom } : { lat, lng }
}

/**
 * Parse coordinates ("35.0116, 135.7681" or with degree/hemisphere markers) or a pasted map link
 * from Wplace, archive.caelest.is, OpenStreetMap, or Google Maps. Mirrors `apps/timelapse/src/lib/geo.ts`.
 */
export function parseArchiveInput(text: string): Spot | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined

  const pair = PAIR.exec(trimmed)
  if (pair) {
    const [, lat, ns, lng, ew] = pair
    const sign = (hemisphere: string | undefined, negative: string) =>
      hemisphere?.toUpperCase() === negative ? -1 : 1
    return validSpot(sign(ns, 'S') * Number(lat), sign(ew, 'W') * Number(lng))
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }

  const query = url.searchParams
  const num = (key: string) => (query.has(key) ? Number(query.get(key)) : undefined)
  const osm = OSM_HASH.exec(url.hash)
  if (osm) return validSpot(Number(osm[2]), Number(osm[3]), Number(osm[1]))

  const google = GOOGLE_AT.exec(url.pathname)
  if (google) return validSpot(Number(google[1]), Number(google[2]), Number(google[3]))

  if (query.has('mlat')) return validSpot(num('mlat'), num('mlon'), num('zoom'))
  return validSpot(num('lat'), num('lng'), num('zoom'))
}

/** Build a production archive link (`https://archive.caelest.is/...`) for an optional spot and time/span. */
export function buildArchiveUrl(
  spot?: Spot,
  options?: { readonly t?: string; readonly span?: string; readonly embed?: boolean },
): string {
  const params: string[] = []
  if (spot) {
    params.push(
      `lat=${roundCoord(spot.lat, 5)}`,
      `lng=${roundCoord(spot.lng, 5)}`,
      `zoom=${roundCoord(spot.zoom ?? DEFAULT_ZOOM, 2)}`,
    )
  }
  if (options?.t) params.push(`t=${options.t}`)
  if (options?.span) params.push(`span=${options.span}`)
  const base = options?.embed ? `${ARCHIVE_URL}embed` : ARCHIVE_URL
  return params.length > 0 ? `${base}?${params.join('&')}` : base
}
