// Two drawings of the same icon roles. Material Symbols is the default; a pixel-style host
// switches to Pixelarticons. The set lives in `$state`, so `useIconSet` can run at any time and
// every mounted `Icon` re-renders in place.
import { ICONS, type IconData, type IconName } from './icons-material.js'
import { PIXEL_ICONS } from './icons-pixel.js'

export type { IconName } from './icons-material.js'

export type IconSet = 'material' | 'pixel'

let active = $state<{ set: IconSet; icons: Readonly<Record<IconName, IconData>> }>({
  set: 'material',
  icons: ICONS,
})

/** Pick which drawings every `Icon` renders; mounted icons update live. */
export const useIconSet = (set: IconSet): void => {
  active = { set, icons: set === 'pixel' ? PIXEL_ICONS : ICONS }
}

export const activeIconSet = (): IconSet => active.set
export const activeIcons = (): Readonly<Record<IconName, IconData>> => active.icons

/**
 * Draw `name` from the active set into `svg`, as `Icon` does, for elements built outside Svelte.
 * Call it again to follow a later `useIconSet`.
 */
export const drawIcon = (svg: SVGSVGElement, name: IconName): void => {
  const icon = active.icons[name]
  svg.setAttribute('viewBox', `0 0 ${icon.width ?? 24} ${icon.height ?? 24}`)
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')
  // Pixelarticons draw on a 24 unit grid in 2 unit strokes: whole pixels at multiples of 12px only.
  if (active.set === 'pixel') svg.setAttribute('shape-rendering', 'crispEdges')
  else svg.removeAttribute('shape-rendering')
  // Iconify bodies are static markup from the package, each path already carrying its fill.
  svg.innerHTML = icon.body
}
