import type { LayoutRect } from '@caelestis/shared'
import type { IconName } from '../foundations/icons.svelte.js'

/** The guide's steps, in order: where Caelestis lives, then that every button can be arranged. */
export type GuideStep = 'moon' | 'layout'

/** The first-run guide over the painter's own buttons, which stay usable under it. */
export interface GuideModel {
  readonly step: GuideStep
  readonly viewport: { readonly width: number; readonly height: number }
  /** The real buttons this step outlines, and what to say each one does. */
  readonly buttons: readonly {
    readonly id: string
    readonly rect: LayoutRect
    readonly says?: string
  }[]
  /** Every button on screen, which the card and the labels keep clear of. */
  readonly onScreen: readonly LayoutRect[]
  /** Wplace's Paint button, which nothing here ever covers. */
  readonly paint: LayoutRect | null
  /** Edit layout's own button, as the panel draws it. */
  readonly editLayout: { readonly icon: IconName; readonly label: string }
}

export type GuideIntent =
  { readonly type: 'next' } | { readonly type: 'skip' } | { readonly type: 'edit-layout' }
