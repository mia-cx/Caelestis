import { type Appearance, type MarkerStyle, pixelStylePresetOf } from '../templates/appearance.js'
import { FADE_MS, fadeProgress } from './fade.js'

/** The template marker's controls a preset moves through, rather than jumps between. */
const FIELDS = [
  'size',
  'width',
  'height',
  'outerRounding',
  'offsetX',
  'offsetY',
  'rotation',
  'opacity',
] as const satisfies readonly (keyof MarkerStyle)[]

type Field = (typeof FIELDS)[number]
type TweenedStyle = Pick<MarkerStyle, Field>

const styleOf = ({ templateMarker: style }: Appearance): TweenedStyle => {
  const tweened: Partial<Record<Field, number>> = {}
  for (const field of FIELDS) tweened[field] = style[field]
  return tweened as TweenedStyle
}

const sameStyle = (left: TweenedStyle, right: TweenedStyle): boolean =>
  FIELDS.every((field) => left[field] === right[field])

const interpolate = (from: TweenedStyle, to: TweenedStyle, progress: number): TweenedStyle => {
  const between: Partial<Record<Field, number>> = {}
  for (const field of FIELDS) between[field] = from[field] + (to[field] - from[field]) * progress
  return between as TweenedStyle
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
  /** What the tweened numbers measure; across a change of it, a tween would mean nothing. */
  readonly form: string
}

const formOf = ({ templateMarker: style }: Appearance): string =>
  `${style.shape}:${style.sides}:${style.unit}:${style.splitSize}`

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
      const form = formOf(target)
      const existing = transitions.get(id)
      if (existing === undefined || existing.form !== form) {
        transitions.set(id, { from: next, target: next, since: now, moving: false, form })
        return { appearance: target, done: true }
      }

      if (!sameStyle(existing.target, next)) {
        const current = valueAt(existing, now)
        const moving =
          !prefersReducedMotion() &&
          (interactive || pixelStylePresetOf(target.templateMarker) !== null)
        transitions.set(id, {
          from: moving ? current : next,
          target: next,
          since: now,
          moving,
          form,
        })
        return { appearance: moving ? withStyle(target, current) : target, done: !moving }
      }

      if (!existing.moving) return { appearance: target, done: true }
      if (now - existing.since >= FADE_MS) {
        transitions.set(id, { from: next, target: next, since: now, moving: false, form })
        return { appearance: target, done: true }
      }
      return { appearance: withStyle(target, valueAt(existing, now)), done: false }
    },
    prune: (keep) => {
      for (const id of transitions.keys()) if (!keep.has(id)) transitions.delete(id)
    },
  }
}
