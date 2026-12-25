import type { MapSize, Rect } from './export.ts'
import type { Place } from './geo.ts'
import type { View } from './player.ts'

/** What the map page gives the tool a page of its own adds to it. */
export type MapTool = {
  view: View
  /** The map's drawing area in CSS pixels. */
  size: MapSize
  /** Whether the tool's button sits beside the tools' column, on a map too short for it below. */
  beside: boolean
  /** Whether the tool is open: opening Share or download closes it, and the other way round. */
  open: boolean
  onOpen: (open: boolean) => void
  /** The area selected on the map, in canvas pixels: the tool's own while it is open. */
  selection: Rect | undefined
  /** Selects an area, or stops selecting. */
  onSelect: (area: Rect | undefined) => void
  flyTo: (place: Place) => void
}
