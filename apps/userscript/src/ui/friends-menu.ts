import type { CaelestisElement, FriendsMenuIntent } from '@caelestis/ui/elements'
import {
  type Friend,
  formatTags,
  friendById,
  friendFrom,
  friends,
  importFriends,
  isFriendSynced,
  loadFriends,
  NAME_MAX,
  NOTE_MAX,
  onFriendsChange,
  parseTags,
  removeFriend,
  saveFriend,
  TAG_MAX,
} from '../friends.js'
import {
  flyToLastPixel,
  hasLastPixel,
  refreshLastPixels,
  watchLastPixels,
} from '../friends-alliance.js'
import { formatFriendsCsv, parseFriendsCsv } from '../friends-csv.js'
import { type Stop, stopAll } from '../listeners.js'
import { startFriendCard } from './friend-card.js'
import { showToast } from './notification-host.js'
import { applyWplaceTheme } from './theme.js'

/**
 * The friends menu, opened from its own control (`c-friends`), or from Wplace's pixel card
 * straight on that painter's form. It is its own element on the page, not a page of the
 * Caelestis panel.
 */

type FriendsElement = CaelestisElement<'caelestis-friends'>

let element: FriendsElement | null = null
let anchor: Element | null = null
/** The player the last form request was for, with what Wplace told us about them. */
let formFor: { readonly key: number; readonly player: Friend } | undefined
let formKey = 0
let importError: string | undefined
const listeners = new Set<() => void>()

export const friendsMenuOpen = (): boolean => anchor !== null

/** Run `listener` whenever the menu opens or closes. */
export const onFriendsMenuChange = (listener: () => void): Stop => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const render = (): void => {
  if (element === null) return
  element.model = {
    open: anchor !== null,
    anchor,
    friends: friends().map((friend) => ({
      ...friend,
      located: hasLastPixel(friend.id),
      synced: isFriendSynced(friend.id),
    })),
    form:
      formFor === undefined
        ? undefined
        : {
            key: formFor.key,
            player: { ...formFor.player, tags: formatTags(formFor.player.tags) },
          },
    limits: { name: NAME_MAX, note: NOTE_MAX, tag: TAG_MAX },
    importError,
  }
}

const setAnchor = (next: Element | null): void => {
  if (next === null) formFor = undefined
  importError = undefined
  anchor = next
  if (next !== null) void refreshLastPixels()
  render()
  for (const listener of listeners) listener()
}

export const closeFriendsMenu = (): void => setAnchor(null)

/** Close the menu if it hangs from something inside `root`, which is leaving the page. */
export const closeFriendsMenuWithin = (root: Element): void => {
  if (anchor !== null && root.contains(anchor)) closeFriendsMenu()
}

/** Open the menu hanging from `from`, or close it if it already hangs there. */
export const toggleFriendsMenu = (from: Element): void => setAnchor(anchor === from ? null : from)

/**
 * Open the menu from `from` on `player`'s form: their saved note and tags if they are a friend,
 * or a blank form to add them.
 */
export const openFriendForm = (from: Element, player: Friend): void => {
  formKey += 1
  formFor = { key: formKey, player: friendById(player.id) ?? player }
  setAnchor(from)
}

const download = (name: string, text: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url))
}

/**
 * A form the pixel card opened is done once saved or removed: the card redraws its row, and the
 * menu would be left hanging from a button that is gone.
 */
const doneFromCard = (): void => {
  if (formFor !== undefined) closeFriendsMenu()
}

const act = (intent: FriendsMenuIntent): void => {
  switch (intent.type) {
    case 'save': {
      // The friend as saved now, or what Wplace last said about them, keeps every field the
      // painter left alone.
      const known =
        friendById(intent.id) ?? (formFor?.player.id === intent.id ? formFor.player : null)
      const { type, tags, ...changed } = intent
      const friend = friendFrom({
        ...known,
        ...changed,
        ...(tags === undefined ? {} : { tags: parseTags(tags) }),
      })
      if (friend !== null) saveFriend(friend)
      doneFromCard()
      return
    }
    case 'remove':
      removeFriend(intent.id)
      doneFromCard()
      return
    case 'fly':
      if (flyToLastPixel(intent.id)) closeFriendsMenu()
      return
    case 'import': {
      try {
        const incoming = parseFriendsCsv(intent.text)
        const added = importFriends(incoming)
        const updated = incoming.length - added
        importError = undefined
        showToast(
          `Imported ${incoming.length} ${incoming.length === 1 ? 'friend' : 'friends'}: ${added} new, ${updated} updated.`,
        )
      } catch (error) {
        importError = error instanceof Error ? error.message : String(error)
      }
      render()
      return
    }
    case 'export':
      download('friends.csv', formatFriendsCsv(friends()))
      return
    case 'close':
      closeFriendsMenu()
  }
}

const mount = (): FriendsElement => {
  const created = document.createElement('caelestis-friends')
  applyWplaceTheme(created)
  created.addEventListener('caelestis-friends-intent', (event) => act(event.detail))
  document.body.append(created)
  return created
}

/** The friends feature: the list, its menu and its rows in Wplace's pixel card. */
export const startFriends = (): Stop => {
  element = mount()
  render()
  return stopAll(
    loadFriends(),
    onFriendsChange(render),
    watchLastPixels(render),
    startFriendCard(),
    () => {
      closeFriendsMenu()
      element?.remove()
      element = null
    },
  )
}
