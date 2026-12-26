import * as m from '@caelestis/i18n/messages'
import { getLocale } from '@caelestis/i18n/runtime'
import { ITEM_SIZES } from '@caelestis/shared'
import type { RailControlModel } from '@caelestis/ui/elements'
import { type LayoutItem, MARKER_TOGGLES } from './layout-items.js'
import { mountRailButton, type RailControl, setRailModel } from './rail-button.js'

/**
 * The buttons of the layout's groups. A group's name and icon come from the controls it shows, so a
 * painter never has to think of either: marker toggles alone are Markers, any other group is the
 * list of its controls, with the icon of the first one of ours.
 */

const buttons = new Map<string, RailControl>()

const buttonId = (group: string): string => `caelestis-group-${group}`

const onlyMarkers = (members: readonly LayoutItem[]): boolean =>
  members.every(({ id }) => MARKER_TOGGLES.includes(id))

const nameOf = (members: readonly LayoutItem[]): string =>
  onlyMarkers(members)
    ? m.feature_group_markers()
    : new Intl.ListFormat(getLocale(), { style: 'narrow' }).format(
        members.map(({ label }) => label),
      )

const modelOf = (members: readonly LayoutItem[], open: boolean): RailControlModel => {
  const ours = members.flatMap(({ element }) => (element === undefined ? [] : [element().model]))
  return {
    // `gridView` stands in for the marker group's own icon.
    icon: onlyMarkers(members) ? 'gridView' : (ours[0]?.icon ?? 'gridView'),
    label: nameOf(members),
    pressed: ours.some(({ pressed }) => pressed === true),
    expanded: open,
    group: true,
  }
}

/** Show each group's name, and whether it's open and anything in it is on. */
export const syncGroupButton = (
  group: string,
  members: readonly LayoutItem[],
  open: boolean,
): void => {
  const button = buttons.get(group)
  const model = modelOf(members, open)
  if (button !== undefined && JSON.stringify(button.model) !== JSON.stringify(model))
    setRailModel(button, model)
}

/** A group as the layout item its button is, for the `members` it has to show. */
export const groupItem = (
  group: string,
  members: readonly LayoutItem[],
  press: (group: string, event: MouseEvent) => void,
): LayoutItem => {
  const button =
    buttons.get(group) ??
    mountRailButton({
      id: buttonId(group),
      model: modelOf(members, false),
      activate: (event) => press(group, event),
    })
  buttons.set(group, button)
  return {
    id: group,
    label: nameOf(members),
    owner: 'caelestis',
    kind: 'control',
    sizes: ITEM_SIZES,
    size: 'm',
    box: `#${buttonId(group)}`,
    hideable: true,
    element: () => button,
    ...(members.some(({ fitsRail }) => fitsRail === false) && { fitsRail: false as const }),
  }
}

/** Take the buttons of groups not in `shown` off the page. */
export const dropGroupButtons = (shown: ReadonlyMap<string, unknown>): void => {
  for (const [group, button] of buttons) if (!shown.has(group)) button.remove()
}
