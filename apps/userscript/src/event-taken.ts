import * as m from '@caelestis/i18n/messages'
import { onVillagesChange, refreshVillages, type Village, villageAt } from './event-villages.js'

/**
 * Tell a painter in the Christmas event's race dialog that someone else took the challenge, before
 * they press race.
 *
 * Wplace shows the challenges a village had when it was opened, and only learns that one is gone
 * when its server refuses the race. So the village is read again when the painter picks a
 * challenge, and each time they add a sticker to their bet. Once the challenge is gone, the dialog
 * says so above its race button and the button stays off. A check that fails or is still running
 * leaves the dialog as Wplace draws it.
 *
 * Caelestis only watches the painter's own clicks here. It never sends a race or a click.
 */

/** Wplace's colour for a lost race. */
const TAKEN_COLOUR = '#ff98aa'

/** The village whose house or challenges the painter pressed last. The dialog names no village. */
let opened: Village | undefined
/** The challenge the painter picked, until they start its race or open another village. */
let picked:
  | {
      readonly village: Village
      readonly offer: number
      readonly content: Element
      /** Stickers in the bet when the dialog was last drawn. */
      bet: number
    }
  | undefined

const isTaken = ({ userId, x, y }: Village, offer: number): boolean => {
  const now = villageAt(x, y)
  // A village that has moved or can't be read says nothing about its challenges.
  return now?.userId === userId && !now.offers.some(({ id }) => id === offer)
}

/** Bring the race dialog, as Wplace has just drawn it, up to date with the picked challenge. */
const update = (): void => {
  if (picked === undefined) return
  const { village, offer, content } = picked
  const race = content.querySelector<HTMLButtonElement>('[data-action="challenge"]')
  const terms = content.querySelector('.terms')
  // Absent on Wplace's other pages, such as the choice of challenges.
  if (race === null || terms === null) return
  const taken = isTaken(village, offer)
  const bet = content.querySelectorAll('[data-action^="unstage:"]').length
  if (bet > picked.bet && !taken) void refreshVillages(village.x, village.y)
  picked.bet = bet
  if (!taken) return
  race.disabled = true
  const message = document.createElement('strong')
  message.style.color = TAKEN_COLOUR
  message.textContent = m.event_challenge_taken()
  // Wplace's own status line, which screen readers announce when it changes.
  terms.replaceChildren(message)
}

/** Wplace redraws the whole page of the dialog on every change. */
const drawn = new MutationObserver(update)

const pick = (offer: number, dialog: Element): void => {
  picked = undefined
  const content = dialog.querySelector('#content')
  const heading = dialog.querySelector('#heading')?.textContent
  // Without the right village a check would answer for someone else's challenge.
  if (opened === undefined || content === null || !heading?.includes(opened.name)) return
  picked = { village: opened, offer, content, bet: 0 }
  drawn.disconnect()
  drawn.observe(content, { childList: true })
  if (!isTaken(opened, offer)) void refreshVillages(opened.x, opened.y)
}

const onClick = (event: MouseEvent): void => {
  // The event draws in open shadow roots, which show their own elements only on the path.
  const target = event.composedPath()[0]
  if (!(target instanceof Element)) return
  const cell = target.closest<HTMLElement>('#land .cell')
  if (cell !== null) {
    opened = villageAt(Number(cell.dataset.x), Number(cell.dataset.y))
    picked = undefined
    return
  }
  const dialog = target.closest('.event-ui #dialog')
  const [action, value] =
    target.closest<HTMLElement>('button[data-action]')?.dataset.action?.split(':') ?? []
  if (dialog === null || action === undefined) return
  if (action === 'offer') pick(Number(value), dialog)
  // Their own race takes the challenge off the village too.
  if (action === 'challenge') picked = undefined
}

/** Watch the event's race dialog. */
export const installTakenChallenges = (): void => {
  onVillagesChange(update)
  // Ahead of Wplace, which stops its village clicks from going further.
  window.addEventListener('click', onClick, true)
}
