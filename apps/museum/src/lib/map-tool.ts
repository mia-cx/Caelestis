import type { MapSize, Rect } from './export.ts'
import type { Place } from './geo.ts'
import type { View } from './player.ts'

/** What the map page gives a tool that takes the place of Share or download on it. */
export type MapTool = {
  view: View
  /** The map's drawing area in CSS pixels. */
  size: MapSize
  /** The area selected on the map, in canvas pixels, while selecting. */
  selection: Rect | undefined
  /** Selects an area, or stops selecting. */
  onSelect: (area: Rect | undefined) => void
  flyTo: (place: Place) => void
}
