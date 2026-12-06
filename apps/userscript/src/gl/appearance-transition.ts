import { type Appearance, type MarkerStyle, pixelStylePresetOf } from '../templates/appearance.js'
import { FADE_MS, fadeProgress } from './fade.js'

/** The template marker's controls a preset moves through, rather than jumps between. */
const FIELDS = [
  'width',
  'height',
  'rounding',
  'offsetX',
  'offsetY',
  'rotation',
  'opacity',
] as const satisfies readonly (keyof MarkerStyle)[]

type TweenedStyle = Pick<MarkerStyle, (typeof FIELDS)[number]>

const styleOf = ({ templateMarker: style }: Appearance): TweenedStyle => ({
  width: style.width,
  height: style.height,
  rounding: style.rounding,
  offsetX: style.offsetX,
  offsetY: style.offsetY,
  rotation: style.rotation,
  opacity: style.opacity,
})

const sameStyle = (left: TweenedStyle, right: TweenedStyle): boolean =>
  FIELDS.every((field) => left[field] === right[field])

const interpolate = (from: TweenedStyle, to: TweenedStyle, progress: number): TweenedStyle => {
  const between = (field: (typeof FIELDS)[number]): number =>
    from[field] + (to[field] - from[field]) * progress
  return {
    width: between('width'),
    height: between('height'),
    rounding: between('rounding'),
    offsetX: between('offsetX'),
    offsetY: between('offsetY'),
    rotation: between('rotation'),
    opacity: between('opacity'),
  }
}

const withStyle = (appearance: Appearance, style: TweenedStyle): Appearance => ({
  ...appearance,
  templateMarker: { ...appearance.templateMarker, ...style },
})

interface Transition {
  readonly from: TweenedStyle
  readonly target: TweenedStyle
  readonly since: number
  readonly moving: boolean
}

export interface AppearanceTransitions {
  readonly advance: (
    id: string,
    target: Appearance,
    now: number,
    interactive?: boolean,
  ) => { appearance: Appearance; done: boolean }
  readonly prune: (keep: ReadonlySet<string>) => void
}

export const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Tween only the named pixel-style shortcuts; freehand slider adjustments remain under the hand.
 *
 * Retargeting starts from the value currently on screen, so two quick preset clicks never snap back
 * to the first one's endpoint before moving toward the second.
 */
export const appearanceTransitionSet = (): AppearanceTransitions => {
  const transitions = new Map<string, Transition>()

  const valueAt = (transition: Transition, now: number): TweenedStyle =>
    transition.moving
      ? interpolate(transition.from, transition.target, fadeProgress(now - transition.since))
      : transition.target

  return {
    advance: (id, target, now, interactive = false) => {
      const next = styleOf(target)
      const existing = transitions.get(id)
      if (existing === undefined) {
        transitions.set(id, { from: next, target: next, since: now, moving: false })
        return { appearance: target, done: true }
      }

      if (!sameStyle(existing.target, next)) {
        const current = valueAt(existing, now)
        const moving =
          !prefersReducedMotion() &&
          (interactive || pixelStylePresetOf(target.templateMarker) !== null)
        transitions.set(id, { from: moving ? current : next, target: next, since: now, moving })
        return { appearance: moving ? withStyle(target, current) : target, done: !moving }
      }

      if (!existing.moving) return { appearance: target, done: true }
      if (now - existing.since >= FADE_MS) {
        transitions.set(id, { from: next, target: next, since: now, moving: false })
        return { appearance: target, done: true }
      }
      return { appearance: withStyle(target, valueAt(existing, now)), done: false }
    },
    prune: (keep) => {
      for (const id of transitions.keys()) if (!keep.has(id)) transitions.delete(id)
    },
  }
}
