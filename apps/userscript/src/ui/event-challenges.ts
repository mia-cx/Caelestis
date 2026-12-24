import type { CaelestisElement, ChallengeModel, ChallengesIntent } from '@caelestis/ui/elements'
import { byRarity, isMissing, onAlbumChange, painterAlbum, stickerRarity } from '../event-album.js'
import {
  type Challenge,
  onVillagesChange,
  VILLAGE_SIZE,
  type Village,
  villageCentre,
  villages,
} from '../event-villages.js'
import { type Stop, stopAll } from '../listeners.js'
import { navigateTo } from '../templates/navigate.js'
import { wplaceLabel, wplaceMessage } from '../wplace-messages.js'
import { applyWplaceTheme } from './theme.js'

/**
 * The Christmas event's challenges, opened from their own control (`c-challenges`): every one in
 * the villages Wplace has read in this tab. It asks Wplace for nothing itself. Choosing one moves
 * the map to its village, where the painter opens it. The feature ends with 2026.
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
    missing: listed.filter(missing).map(modelOf),
    others: listed.filter((challenge) => !missing(challenge)).map(modelOf),
  }
}

const setAnchor = (next: Element | null): void => {
  anchor = next
  render()
  for (const listener of listeners) listener()
}

/** Open the window hanging from `from`, or close it if it already hangs there. */
export const toggleChallenges = (from: Element): void => setAnchor(anchor === from ? null : from)

const act = (intent: ChallengesIntent): void => {
  if (intent.type === 'go') {
    const userId = painterAlbum()?.userId
    const chosen =
      userId === undefined ? undefined : challenges(userId).find(({ key }) => key === intent.key)
    if (chosen === undefined) return
    navigateTo({ ...villageCentre(chosen.village), width: VILLAGE_VIEW, height: VILLAGE_VIEW })
  }
  setAnchor(null)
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
  return stopAll(onVillagesChange(render), onAlbumChange(render), () => {
    setAnchor(null)
    element?.remove()
    element = null
  })
}
