import type { CaelestisElement, ChallengeModel, ChallengesIntent } from '@caelestis/ui/elements'
import { byRarity, isMissing, onAlbumChange, painterAlbum, stickerRarity } from '../event-album.js'
import {
  type Challenge,
  onVillagesChange,
  refreshAllVillages,
  VILLAGE_SIZE,
  type Village,
  villageCentre,
  villages,
} from '../event-villages.js'
import { type Stop, stopAll } from '../listeners.js'
import { navigateTo, type ScreenArea } from '../templates/navigate.js'
import { eventRoot } from '../wplace-event.js'
import { onWplaceCatalog, wplaceLabel, wplaceMessage } from '../wplace-messages.js'
import {
  closeFinishCalendar,
  finishCalendarOpen,
  onFinishCalendarChange,
} from './finish-calendar.js'
import { closeFriendsMenu, friendsMenuOpen, onFriendsMenuChange } from './friends-menu.js'
import { applyWplaceTheme } from './theme.js'

/**
 * The Christmas event's challenges, opened from their own control (`c-challenges`): every one in
 * the villages Wplace has read in this tab. It asks Wplace for them again only when the painter
 * presses refresh. Choosing one moves the map to its village, where the painter opens it; the list
 * stays open for the next. The feature ends with 2026.
 */

type ChallengesElement = CaelestisElement<'caelestis-challenges'>

interface Listed extends Challenge {
  readonly key: string
  readonly village: Village
}

/** What the map frames around a village, in pixels: the village and a part of its neighbours. */
const VILLAGE_VIEW = VILLAGE_SIZE * 1.5

let element: ChallengesElement | null = null
let anchor: Element | null = null
let refresh: 'ready' | 'busy' | 'failed' = 'ready'
const listeners = new Set<() => void>()

/** Other painters' challenges, the rarest first and the newest first of each sticker. */
const challenges = (userId: number): Listed[] => {
  const listed = new Map<string, Listed>()
  for (const village of villages()) {
    if (village.userId === userId) continue
    for (const offer of village.offers) {
      const key = `${village.userId}:${offer.id}`
      listed.set(key, { ...offer, key, village })
    }
  }
  return [...listed.values()].sort(
    (left, right) =>
      byRarity(left.sticker, right.sticker) ||
      right.at - left.at ||
      left.key.localeCompare(right.key),
  )
}

const modelOf = ({ key, sticker, village }: Listed): ChallengeModel => {
  const rarity = stickerRarity(sticker)
  return {
    key,
    sticker: wplaceMessage(`christmas_album_sticker_${sticker}`) ?? sticker,
    rarity: rarity && {
      id: rarity,
      label: wplaceLabel(`christmas_album_rules_tier_${rarity}`),
    },
    village: village.name,
  }
}

export const challengesOpen = (): boolean => anchor !== null

/** Run `listener` whenever the window opens or closes. */
export const onChallengesChange = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const render = (): void => {
  if (element === null) return
  const album = painterAlbum()
  // Closed, it lists nothing, so villages arriving on every pan cost nothing.
  const listed = album && anchor !== null ? challenges(album.userId) : []
  const missing = (challenge: Listed): boolean => !!album && isMissing(album, challenge.sticker)
  element.model = {
    open: anchor !== null,
    anchor,
    joined: album !== null,
    refresh: villages().length === 0 ? 'unavailable' : refresh,
    missing: listed.filter(missing).map(modelOf),
    others: listed.filter((challenge) => !missing(challenge)).map(modelOf),
  }
}

const setAnchor = (next: Element | null): void => {
  if (refresh === 'failed') refresh = 'ready'
  anchor = next
  render()
  for (const listener of listeners) listener()
}

/** Close the window, if it is open. */
export const closeChallenges = (): void => {
  if (anchor !== null) setAnchor(null)
}

/** Open the window hanging from `from`, or close it if it already hangs there. */
export const toggleChallenges = (from: Element): void => {
  if (anchor === from) {
    closeChallenges()
    return
  }
  // They hang in the same spot.
  if (friendsMenuOpen()) closeFriendsMenu()
  if (finishCalendarOpen()) closeFinishCalendar()
  setAnchor(from)
}

/** Friends or the Finish calendar opened over this window. */
const yieldTo = (isOpen: () => boolean) => (): void => {
  if (isOpen()) closeChallenges()
}

/**
 * Escape closes the window from anywhere on the page, but first whatever lies over it: the event's
 * modal dialog, or any other dialog or popover with the focus.
 */
const onKeyDown = (event: KeyboardEvent): void => {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  // The event redraws its dialog under the painter, which can leave the focus on the page itself.
  if (eventRoot()?.querySelector('dialog[open]')) return
  const inDialog = event
    .composedPath()
    .some((node) => node instanceof HTMLElement && node.matches('dialog, [popover]'))
  if (!inDialog) closeChallenges()
}

/** The part of the map that `covers` leaves free on one side of it, where a village fits largest. */
const uncovered = ({ left, top, right, bottom }: DOMRect): ScreenArea => {
  const { innerWidth: width, innerHeight: height } = window
  const sides: ScreenArea[] = [
    { left: 0, top: 0, width: left, height },
    { left: right, top: 0, width: width - right, height },
    { left: 0, top: 0, width, height: top },
    { left: 0, top: bottom, width, height: height - bottom },
  ]
  const narrowest = (side: ScreenArea): number => Math.min(side.width, side.height)
  return sides.reduce((best, side) => (narrowest(side) > narrowest(best) ? side : best))
}

const refreshList = async (): Promise<void> => {
  if (refresh === 'busy') return
  refresh = 'busy'
  render()
  refresh = (await refreshAllVillages()) ? 'ready' : 'failed'
  render()
}

const act = (intent: ChallengesIntent): void => {
  if (intent.type === 'refresh') {
    void refreshList()
    return
  }
  if (intent.type === 'close') {
    closeChallenges()
    return
  }
  const userId = painterAlbum()?.userId
  const chosen =
    userId === undefined ? undefined : challenges(userId).find(({ key }) => key === intent.key)
  if (chosen === undefined) return
  navigateTo(
    { ...villageCentre(chosen.village), width: VILLAGE_VIEW, height: VILLAGE_VIEW },
    { area: uncovered(intent.covers) },
  )
}

const mount = (): ChallengesElement => {
  const created = document.createElement('caelestis-challenges')
  applyWplaceTheme(created)
  created.addEventListener('caelestis-challenges-intent', (event) => act(event.detail))
  document.body.append(created)
  return created
}

/** The challenges feature: its window, redrawn as Wplace reads villages and the album. */
export const startChallenges = (): Stop => {
  element = mount()
  render()
  window.addEventListener('keydown', onKeyDown)
  return stopAll(
    onVillagesChange(render),
    onAlbumChange(render),
    onWplaceCatalog(render),
    onFriendsMenuChange(yieldTo(friendsMenuOpen)),
    onFinishCalendarChange(yieldTo(finishCalendarOpen)),
    () => {
      window.removeEventListener('keydown', onKeyDown)
      closeChallenges()
      element?.remove()
      element = null
    },
  )
}
