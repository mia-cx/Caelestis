import type { Appearance, MarkerKind, MarkerStyle, MarkerUnit } from './values.js'

/** A number that stays with one kind: the mismatch marker's unpainted limit and fade. */
export type AppearanceNumberKey = 'unpaintedLimit' | 'otherOpacity'

export type AppearanceBooleanKey =
  | 'markMismatch'
  | 'markUnpainted'
  | 'markSelectedColour'
  | 'markOverflow'
  | 'dimOthers'

export type AppearanceColourKey = 'otherColour'

/** A marker style control that a slider edits. */
export type MarkerNumberKey = {
  [Key in keyof MarkerStyle]: MarkerStyle[Key] extends number ? Key : never
}[keyof MarkerStyle]

export type AppearanceGroupKey = 'pixels' | 'markers' | 'colours'

export interface AppearanceGroupModel {
  readonly owned: boolean
  readonly locked?: boolean
}

export type AppearanceValuesModel = Omit<Appearance, 'hiddenColours'>

/** One slider: a control of one kind's marker style, or a setting that stays with one kind. */
export type AppearanceSliderModel = (
  | { readonly kind: MarkerKind; readonly key: MarkerNumberKey }
  | { readonly kind?: undefined; readonly key: AppearanceNumberKey }
) & {
  readonly label: string
  readonly value: number
  readonly defaultValue: number
  readonly min: number
  readonly max: number
  readonly step: number
  readonly format: 'percent' | 'degrees' | 'pixels' | 'decimal-pixels' | 'count'
  readonly disabled?: boolean
}

/** One control of one kind's marker style, with a value of that control's type. */
export type MarkerValue =
  | { readonly kind: MarkerKind; readonly key: MarkerNumberKey; readonly value: number }
  | {
      [Key in Exclude<keyof MarkerStyle, MarkerNumberKey>]: {
        readonly kind: MarkerKind
        readonly key: Key
        readonly value: MarkerStyle[Key]
      }
    }[Exclude<keyof MarkerStyle, MarkerNumberKey>]

export interface AppearancePresetModel {
  readonly id: string
  readonly label: string
  readonly active: boolean
  readonly disabled?: boolean
}

export interface AppearancePaletteColourModel {
  readonly index: number
  readonly name: string
  readonly hex: string
  readonly kind: 'free' | 'premium'
  readonly visible: boolean
}

export interface AppearanceEditorModel {
  /** The global defaults page, or one template's compact overlay menu with collapsible groups. */
  readonly variant: 'defaults' | 'overlay'
  readonly values: AppearanceValuesModel
  /** What each setting resets to, and what a group's reset puts every setting back to. */
  readonly defaults: AppearanceValuesModel
  readonly sliders: readonly AppearanceSliderModel[]
  readonly pixelPresets: readonly AppearancePresetModel[]
  readonly colourPresets: readonly AppearancePresetModel[]
  readonly palette: readonly AppearancePaletteColourModel[]
  readonly onlySelectedColour: boolean
  readonly showOnlySelectedColour?: boolean
  /** Marker accounting is unavailable on drawing surfaces that do not expose paint snapshots. */
  readonly showMarkers?: boolean
  /** Overflow markers need Wplace's paint mode; a host without drafts leaves them out. */
  readonly showOverflow?: boolean
  readonly paintOpen: boolean
  readonly selectedColourName?: string
  readonly groups?: Readonly<Record<AppearanceGroupKey, AppearanceGroupModel>>
  readonly disabled?: boolean
}

export type AppearanceEditorIntent =
  | { readonly type: 'layout'; readonly settled?: boolean }
  /** A colour picker opened or closed; hosts hold rebuilds while one is open. */
  | { readonly type: 'picker'; readonly open: boolean }
  /** A slider or colour picker moving; nothing is saved yet. */
  | ({ readonly type: 'preview-marker' } & MarkerValue)
  /** The value a slider or colour picker settled on. */
  | ({ readonly type: 'commit-marker' } & MarkerValue)
  /** A switch or choice, saved at once. */
  | ({ readonly type: 'set-marker' } & MarkerValue)
  /**
   * A unit chosen, saved at once. The host converts every length it covers at the map's current
   * zoom, so the marker looks the same on screen.
   */
  | {
      readonly type: 'set-marker-unit'
      readonly kind: MarkerKind
      readonly key: 'unit' | 'outlineUnit'
      readonly value: MarkerUnit
    }
  /** A group's reset: one kind's whole style and its switch, back to these values. */
  | {
      readonly type: 'reset-marker'
      readonly kind: MarkerKind
      readonly style: MarkerStyle
      readonly on: boolean
    }
  | {
      readonly type: 'preview-number'
      readonly key: AppearanceNumberKey
      readonly value: number
    }
  | {
      readonly type: 'commit-number'
      readonly key: AppearanceNumberKey
      readonly value: number
    }
  | {
      readonly type: 'set-boolean'
      readonly key: AppearanceBooleanKey
      readonly value: boolean
    }
  | {
      readonly type: 'set-colour'
      readonly key: AppearanceColourKey
      readonly value: string | null
    }
  | { readonly type: 'preview-colour'; readonly key: AppearanceColourKey; readonly value: string }
  | { readonly type: 'commit-colour'; readonly key: AppearanceColourKey; readonly value: string }
  | { readonly type: 'pixel-preset'; readonly id: string }
  | { readonly type: 'colour-preset'; readonly id: string }
  | { readonly type: 'toggle-colour'; readonly index: number; readonly visible: boolean }
  | { readonly type: 'only-selected-colour'; readonly value: boolean }
  | {
      readonly type: 'set-group-owned'
      readonly group: AppearanceGroupKey
      readonly owned: boolean
    }
