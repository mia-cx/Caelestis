import * as m from '@caelestis/i18n/messages'
import { type ColourProgress, WPLACE_PALETTE } from '@caelestis/shared'

const sort = <Key extends string>(key: Key, label: () => string) => ({
  key,
  get label() {
    return label()
  },
})

/**
 * The orderings a colour progress list offers, in menu order, for any host that renders the picker.
 * Labels read the catalog when shown, so a server render takes each request's language.
 */
export const COLOUR_PROGRESS_SORTS = [
  sort('index', m.colour_sort_index),
  sort('name', m.colour_sort_name),
  sort('progress', m.colour_sort_progress),
  sort('progress-asc', m.colour_sort_progress_asc),
  sort('remaining', m.colour_sort_remaining),
  sort('remaining-asc', m.colour_sort_remaining_asc),
  sort('mismatched', m.colour_sort_mismatched),
  sort('unpainted', m.colour_sort_unpainted),
  sort('total', m.colour_sort_total),
  sort('free', m.colour_sort_free),
  sort('premium', m.colour_sort_premium),
] as const

export type ColourProgressSort = (typeof COLOUR_PROGRESS_SORTS)[number]['key']

type SortableColour = Omit<ColourProgress, 'known'>

const done = (colour: SortableColour): number =>
  colour.total === 0 ? 0 : colour.completed / colour.total
const left = (colour: SortableColour): number => colour.total - colour.completed
const notKind = (colour: SortableColour, kind: 'free' | 'premium'): number =>
  Number(WPLACE_PALETTE[colour.index]?.kind !== kind)

/** Orders colour rows by `sort`; ties fall back to palette order. */
export const compareColours =
  (sort: ColourProgressSort) =>
  (a: SortableColour, b: SortableColour): number => {
    const difference = (() => {
      switch (sort) {
        case 'index':
          return 0
        case 'name':
          return (WPLACE_PALETTE[a.index]?.name ?? '').localeCompare(
            WPLACE_PALETTE[b.index]?.name ?? '',
          )
        case 'progress':
          return done(b) - done(a)
        case 'progress-asc':
          return done(a) - done(b)
        case 'remaining':
          return left(b) - left(a)
        case 'remaining-asc':
          return left(a) - left(b)
        case 'mismatched':
          return b.mismatched - a.mismatched
        case 'unpainted':
          return b.unpainted - a.unpainted
        case 'total':
          return b.total - a.total
        case 'free':
          return notKind(a, 'free') - notKind(b, 'free')
        case 'premium':
          return notKind(a, 'premium') - notKind(b, 'premium')
      }
    })()
    return difference || a.index - b.index
  }
