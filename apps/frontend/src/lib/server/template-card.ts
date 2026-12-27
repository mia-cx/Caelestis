import {
  boundsRect,
  canvasPixelToLatLng,
  DAY_SECONDS,
  HOUR_SECONDS,
  type Manifest,
  resolveProgressWindows,
  type Template,
  WORLD_PIXELS,
} from '@caelestis/shared'
import { MUSEUM_URL } from '#lib/deployment.js'
import { historyPeriod, museumRecords, timelapsePeriod } from '#lib/timelapse.js'

/** The map on a card Wplace Museum draws, in pixels. */
const MAP = { width: 1920, height: 1080 }
/** The whole card: the map above a strip of credits. */
export const TEMPLATE_CARD_SIZE = { width: MAP.width, height: MAP.height + 48 }
/** Space around the artwork on each side, as a share of its size. */
const MARGIN = 0.15
/** How long the timelapse takes to play, however much time it covers. */
const PLAYS_FOR = '10s'
/** The width of the world at zoom 0 of a web map, in pixels. */
const WORLD_AT_ZOOM_0 = 512

export interface TemplateCard {
  /** The timelapse, or the still while there is too little to play. */
  readonly image: string
  readonly animated: boolean
  /** The last moment `image` shows. */
  readonly still: string
}

/** The museum's `lat`, `lng` and `zoom` for a view of the artwork. */
const viewOf = (bbox: Template['bbox']): string => {
  const { x, y, width, height } = boundsRect(bbox)
  const { lat, lng } = canvasPixelToLatLng({
    // Artwork can run over the canvas's edge, where longitude wraps.
    x: (x + width / 2) % WORLD_PIXELS,
    y: y + height / 2,
  })
  const scale = Math.min(MAP.width / width, MAP.height / height) / (1 + 2 * MARGIN)
  const zoom = Math.log2((scale * WORLD_PIXELS) / WORLD_AT_ZOOM_0)
  return `lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&zoom=${zoom.toFixed(2)}`
}

const time = (seconds: number): string =>
  new Date(seconds * 1_000).toISOString().replace('.000Z', 'Z')

/**
 * The card Wplace Museum draws of a template's timelapse, or null when the museum doesn't record
 * this server's canvas. The museum keeps each card it draws under its address, so while a template
 * runs its card ends at the last midnight UTC and every link that day shares one drawing. A
 * template with nothing to play by then gets a still of the canvas as it was at that midnight, or
 * at the last full hour if it was created since.
 */
export const templateCard = (manifest: Manifest, template: Template): TemplateCard | null => {
  if (!museumRecords(manifest, manifest.server)) return null
  const now = Math.floor(Date.now() / 1_000)
  const progressWindow = resolveProgressWindows(manifest).get(template.id)
  const dated = [{ ...template, ...(progressWindow && { progressWindow }) }]
  // Imported history can start earlier, but reading it would hold up the page.
  const { from, to, running } = timelapsePeriod(dated, historyPeriod(dated, [], now), now)
  const card = `${MUSEUM_URL}/card.webp?${viewOf(template.bbox)}`
  const midnight = now - (now % DAY_SECONDS)
  const end = running ? midnight : to
  if (from < end)
    return {
      image: `${card}&t=${time(from)}&end=${time(end)}&duration=${PLAYS_FOR}`,
      animated: true,
      still: `${card}&t=${time(end)}`,
    }
  // Created today, or after its folder's progress window ended.
  const stopped = Math.floor(
    Math.min(template.finishedAt ?? Infinity, template.timelapseFrozenAt ?? Infinity) / 1_000,
  )
  const latest = template.createdAt / 1_000 < midnight ? midnight : now - (now % HOUR_SECONDS)
  const still = `${card}&t=${time(Math.min(stopped, latest))}`
  return { image: still, animated: false, still }
}
