/**
 * Opacity ramps, for anything that can be switched on and off. The curve and its duration live in
 * @caelestis/shared (motion.ts), shared with the product site.
 */
import { FADE_MS, fadeProgress } from '@caelestis/shared'

export { FADE_MS, fadeProgress }

interface Fade {
  /** Where the ramp started, so a fade interrupted midway carries on from where it was. */
  readonly from: number
  readonly to: number
  readonly since: number
}

export interface Ramps {
  /** Advance a ramp towards `target`, and say whether it still has somewhere to go. */
  readonly advance: (id: string, target: number, now: number) => { value: number; done: boolean }
  /** Drop ramps for things that no longer exist. */
  readonly prune: (keep: ReadonlySet<string>) => void
}

/**
 * A set of ramps, keyed by whatever the caller is fading.
 *
 * `startAt` decides what an unseen ramp is worth on its first frame. `'zero'` makes everything
 * arrive, which is right for the thing itself. `'target'` starts settled, which is right for
 * anything drawn *inside* something that is already arriving — two ramps multiplied together take
 * twice as long to reach full and look like a slower fade rather than a composed one.
 */
export const ramps = ({ startAt = 'zero' }: { startAt?: 'zero' | 'target' } = {}): Ramps => {
  const fades = new Map<string, Fade>()

  const at = (fade: Fade, now: number): number => {
    return fade.from + (fade.to - fade.from) * fadeProgress(now - fade.since)
  }

  return {
    advance: (id, target, now) => {
      const existing = fades.get(id)
      if (existing === undefined) {
        const from = startAt === 'target' ? target : 0
        fades.set(id, { from, to: target, since: now })
        return { value: from, done: from === target }
      }
      const value = at(existing, now)
      if (existing.to !== target) {
        fades.set(id, { from: value, to: target, since: now })
        return { value, done: false }
      }
      return { value, done: (now - existing.since) / FADE_MS >= 1 }
    },
    prune: (keep) => {
      for (const id of [...fades.keys()]) if (!keep.has(id)) fades.delete(id)
    },
  }
}
