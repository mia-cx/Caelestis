import type { FriendsMenuIntent } from '@caelestis/ui/elements'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../friends-alliance.js', () => ({
  flyToLastPixel: () => false,
  hasLastPixel: () => false,
  refreshLastPixels: async () => {},
  watchLastPixels: () => () => {},
}))
vi.mock('./friend-card.js', () => ({ startFriendCard: () => () => {} }))
vi.mock('./theme.js', () => ({ applyWplaceTheme: vi.fn() }))

import { friendById, saveFriend } from '../friends.js'
import { startFriends } from './friends-menu.js'

const ada = {
  id: 7,
  name: 'Ada',
  note: 'paints the moon',
  tags: ['crew'],
  allianceId: 0,
  allianceName: '',
  equippedFlag: 0,
}

const intend = (detail: FriendsMenuIntent): void => {
  document
    .querySelector('caelestis-friends')
    ?.dispatchEvent(new CustomEvent('caelestis-friends-intent', { detail }))
}

let stop: (() => void) | undefined
afterEach(() => {
  stop?.()
  document.body.replaceChildren()
})

it('applies an edited note to the friend as synced since, keeping their newer tags', () => {
  stop = startFriends()
  saveFriend(ada)
  // Another device retags them while this one edits the note.
  saveFriend({ ...ada, tags: ['sky'] })

  intend({ type: 'save', id: 7, note: 'griefed the moon' })

  expect(friendById(7)).toEqual({ ...ada, note: 'griefed the moon', tags: ['sky'] })
})
