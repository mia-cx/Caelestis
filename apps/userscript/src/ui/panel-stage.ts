import { addDocumentStyle } from '../document-style.js'

/**
 * The map stage, pushed in by the docked panel.
 *
 * Wplace's `.disable-pinch-zoom` is the box every one of its docks is positioned in. The panel
 * narrows it from the side it docks on, so Wplace's controls reflow to the panel's inner edge and
 * the centre docks re-centre over the map that is still visible. The map canvas inside keeps its
 * full size and is clipped by the stage, so MapLibre never resizes and the map itself stays put;
 * only the docks glide.
 *
 * Plain unlayered rules: they outrank Tailwind's layered utilities without `!important`.
 */

export type PanelSide = 'left' | 'right'

const STAGE = '.disable-pinch-zoom'
/** The panel slide's curve, `--caelestis-ease-smooth-out`, which isn't defined on the page. */
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

const STAGE_RULES = `
html { --caelestis-stage-start: 0px; --caelestis-stage-end: 0px; --caelestis-stage-glide: 0ms; }
${STAGE}, ${STAGE} > .maplibregl-map { transition: margin var(--caelestis-stage-glide) ${EASE}; }
${STAGE} { margin-inline: var(--caelestis-stage-start) var(--caelestis-stage-end); }
${STAGE} > .maplibregl-map { margin-inline-start: calc(-1 * var(--caelestis-stage-start)); }
@media (prefers-reduced-motion: reduce) { ${STAGE}, ${STAGE} > .maplibregl-map { transition: none; } }`

const listeners = new Set<() => void>()
let observed: Element | null = null
let observer: ResizeObserver | null = null
let styled = false

/** Follow the stage's box every frame it changes size, including through its glide. */
export const onStageResize = (listener: () => void): void => {
  listeners.add(listener)
}

const observeStage = (): void => {
  const stage = document.querySelector(STAGE)
  if (stage === observed) return
  observer ??= new ResizeObserver(() => {
    for (const listener of listeners) listener()
  })
  if (observed !== null) observer.unobserve(observed)
  observed = stage
  if (stage !== null) observer.observe(stage)
}

/**
 * Inset the stage by `width` on `side`, gliding over `glideMs`; a null side gives the room back.
 * Call it with no glide while the panel is being resized, so the docks track the pointer.
 */
export const pushStage = (side: PanelSide | null, width: number, glideMs: number): void => {
  if (!styled) {
    addDocumentStyle(STAGE_RULES)
    styled = true
  }
  observeStage()
  const root = document.documentElement.style
  root.setProperty('--caelestis-stage-glide', `${glideMs}ms`)
  root.setProperty('--caelestis-stage-start', side === 'left' ? `${width}px` : '0px')
  root.setProperty('--caelestis-stage-end', side === 'right' ? `${width}px` : '0px')
}
