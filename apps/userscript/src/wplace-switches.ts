import * as m from '@caelestis/i18n/messages'
import { isRecord } from '@caelestis/shared'
import { storedSwitches } from './stored-switches.js'

/**
 * The Wplace-side switches a painter can flip, shown in the extension's toolbar popup as well as
 * the page: performance patches for Wplace's own client, and Caelestis's rows in Wplace's
 * Settings › Accessibility panel.
 */

/**
 * Each patch has its own switch, so a patch that turns out to break something can be turned off
 * without a new release. `wplace-patches.ts` says what each one does.
 */
const WPLACE_PATCHES = {
  'hover-canvas': {
    label: m.patch_hover_canvas(),
    hint: m.patch_hover_canvas_hint(),
  },
  'highlight-order': {
    label: m.patch_highlight_order(),
    hint: m.patch_highlight_order_hint(),
  },
  'tile-refresh': {
    label: m.patch_tile_refresh(),
    hint: m.patch_tile_refresh_hint(),
  },
  'draft-refresh': {
    label: m.patch_draft_refresh(),
    hint: m.patch_draft_refresh_hint(),
  },
  'pick-tile': {
    label: m.patch_pick_tile(),
    hint: m.patch_pick_tile_hint(),
  },
  'capture-dedupe': {
    label: m.patch_capture_dedupe(),
    hint: m.patch_capture_dedupe_hint(),
  },
  'marker-animations': {
    label: m.patch_marker_animations(),
    hint: m.patch_marker_animations_hint(),
  },
} satisfies Record<string, { readonly label: string; readonly hint: string }>

export type WplacePatch = keyof typeof WPLACE_PATCHES

const PATCH_IDS = Object.keys(WPLACE_PATCHES) as WplacePatch[]

export const isWplacePatch = (value: unknown): value is WplacePatch =>
  typeof value === 'string' && Object.hasOwn(WPLACE_PATCHES, value)

/** Stored as the list of patches switched off, so a new patch starts on. */
const patches = storedSwitches(
  'caelestis.wplace-patches.v1',
  Object.fromEntries(PATCH_IDS.map((id) => [id, true])) as Record<WplacePatch, boolean>,
  {
    parse: (stored) =>
      Array.isArray(stored)
        ? Object.fromEntries(stored.filter(isWplacePatch).map((id) => [id, false]))
        : {},
    serialise: (switches) => PATCH_IDS.filter((id) => !switches[id]),
  },
)

export const isWplacePatchEnabled = (patch: WplacePatch): boolean => patches.isOn(patch)

export const setWplacePatchEnabled = (patch: WplacePatch, enabled: boolean): void =>
  patches.set(patch, enabled)

/** Notified when a patch is switched on or off, so it can apply or undo itself immediately. */
export const onWplacePatchChange = patches.onChange

/** Every patch with its settings copy and current switch, in settings order. */
export const wplacePatchSettings = (): {
  readonly id: WplacePatch
  readonly label: string
  readonly hint: string
  readonly enabled: boolean
}[] => PATCH_IDS.map((id) => ({ id, ...WPLACE_PATCHES[id], enabled: patches.isOn(id) }))

/** Caelestis's Accessibility switches. Both start on. */
const OPTION_DEFAULTS = { falseType: true, cursors: true }

type WplaceOption = keyof typeof OPTION_DEFAULTS

const options = storedSwitches<WplaceOption>('caelestis.wplace-options.v1', OPTION_DEFAULTS, {
  parse: (stored) =>
    isRecord(stored)
      ? Object.fromEntries(
          Object.entries(stored).filter(
            ([key, value]) => Object.hasOwn(OPTION_DEFAULTS, key) && typeof value === 'boolean',
          ),
        )
      : {},
  serialise: (switches) => switches,
})

export const wplaceOptions = options.all

export const setWplaceOption = options.set

/** Notified when an Accessibility switch flips, here or in the toolbar popup. */
export const onWplaceOptionChange = options.onChange

/** Test seam: read both switch sets from storage afresh and forget their listeners. */
export const resetWplaceSwitches = (): void => {
  patches.reset()
  options.reset()
}
