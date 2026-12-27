import { arrange, type Badge } from './badges.ts'
import { createFollower } from './follow.ts'
import type { Headquarters, Rankings } from './types.ts'

/** Whether two answers hold the same headquarters: most moments change none. */
const same = (a: Headquarters[], b: Headquarters[]) =>
  a.length === b.length &&
  a.every((hq, i) => {
    const { alliance, since, pixels, picture } = b[i]
    return (
      hq.alliance === alliance &&
      hq.since === since &&
      hq.pixels === pixels &&
      hq.picture === picture
    )
  })

/**
 * Follows the headquarters through time: call `at` with every change of the moment, and `show`
 * gets the badges standing then. Each headquarters says since when it stands, so going back takes
 * away only what came later: a reply that comes after the moment moved back still counts, and
 * playing in reverse never blinks.
 */
export function followHeadquarters(rankings: Rankings, show: (badges: Badge[]) => void) {
  let t = 0
  let answered: Headquarters[] = []
  let all: Badge[] = []
  let shown: Badge[] = []

  function update() {
    const standing = all.filter(({ hq }) => !(hq.since > t))
    // Passing time moves nothing while the same ones stand.
    if (standing.length === shown.length && standing.every((badge, i) => badge === shown[i])) return
    shown = standing
    show(shown)
  }

  const follower = createFollower<Headquarters[]>(
    (now) => {
      const answer = (now.state === 'ready' && now.answer) || []
      if (!same(answer, answered)) all = arrange(answer)
      answered = answer
      update()
    },
    () => Number.NEGATIVE_INFINITY,
  )
  const ask = (at: number, signal: AbortSignal) => rankings.headquarters(at, signal)
  return {
    at(moment: number) {
      t = moment
      update()
      follower.want({ subject: 'headquarters', t, ask })
    },
    stop: follower.stop,
  }
}
