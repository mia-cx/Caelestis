import * as m from '@caelestis/i18n/messages'
import { CURVE_MODELS } from '../colour.js'
import type { ColourChannel, CurvePoints, Effect, OneInputCurve } from '../ditherette.js'

export type EffectKind = Effect['effect']
export type EffectOf<K extends EffectKind> = Extract<Effect, { effect: K }>
interface ChannelOption {
  readonly channel: ColourChannel
  /** The model's name, such as "OKLCH". */
  readonly model: string
  /** The channel's own name, such as "Hue". */
  readonly name: string
  /** Both, such as "OKLCH · Hue". */
  readonly label: string
}

/** Every channel a curve can read or change, grouped by model. Names read the catalog when shown. */
export const CURVE_CHANNELS: readonly ChannelOption[] = CURVE_MODELS.flatMap((model) =>
  model.channels.map((info) => ({
    // Each model lists only its own channels, so every pair is a valid ColourChannel.
    channel: { model: model.id, channel: info.name } as ColourChannel,
    model: model.label,
    get name() {
      return info.label
    },
    get label() {
      return `${model.label} · ${info.label}`
    },
  })),
)

export const channelKey = ({ model, channel }: ColourChannel) => `${model}:${channel}`
export const sameChannel = (left: ColourChannel, right: ColourChannel) =>
  channelKey(left) === channelKey(right)
/** The channel's names. Every ColourChannel is listed; the fallback only satisfies the type. */
export const channelInfo = (channel: ColourChannel): ChannelOption =>
  CURVE_CHANNELS.find((option) => sameChannel(option.channel, channel)) ?? {
    channel,
    model: channel.model,
    name: channel.channel,
    label: channelKey(channel),
  }
export const channelLabel = (channel: ColourChannel): string => channelInfo(channel).label
/** The channel a select's value, a `channelKey`, names. */
export const channelFor = (key: string): ColourChannel | undefined =>
  CURVE_CHANNELS.find(({ channel }) => channelKey(channel) === key)?.channel

export const STRAIGHT: CurvePoints = [
  [0, 0],
  [1, 1],
]
/** A neutral adjustment: no change anywhere. */
export const FLAT: CurvePoints = [
  [0, 0.5],
  [1, 0.5],
]

/**
 * A neutral curve from `x` to `y`: a remap on the diagonal when it reads and writes one channel,
 * otherwise a flat adjustment.
 */
export function neutralCurve(x: ColourChannel, y: ColourChannel): OneInputCurve {
  return sameChannel(x, y)
    ? { kind: 'remap', x, y, points: STRAIGHT }
    : { kind: 'adjust', x, y, points: FLAT }
}

/** New curves steps start with a lightness curve that bends tone without shifting hue. */
const OKLCH_LIGHTNESS: ColourChannel = { model: 'oklch', channel: 'lightness' }

type CatalogEntry<K extends EffectKind> = {
  /** Name shown in menus and given to new instances. */
  readonly label: string
  /** A neutral step: adding it leaves the image unchanged, except palette fit. */
  readonly create: () => EffectOf<K>
}

/** Every built-in effect the website offers, in menu order. Labels read the catalog when shown. */
export const EFFECTS: { readonly [K in EffectKind]: CatalogEntry<K> } = {
  levels: {
    get label() {
      return m.studio_effect_levels()
    },
    create: () => ({
      effect: 'levels',
      enabled: true,
      channel: 'rgb',
      input: { black: 0, white: 1 },
      gamma: 1,
      output: { black: 0, white: 1 },
    }),
  },
  curves: {
    get label() {
      return m.studio_effect_curves()
    },
    create: () => ({
      effect: 'curves',
      enabled: true,
      curves: [neutralCurve(OKLCH_LIGHTNESS, OKLCH_LIGHTNESS)],
    }),
  },
  'brightness-contrast': {
    get label() {
      return m.studio_effect_brightness_contrast()
    },
    create: () => ({ effect: 'brightness-contrast', enabled: true, brightness: 0, contrast: 0 }),
  },
  exposure: {
    get label() {
      return m.studio_effect_exposure()
    },
    create: () => ({ effect: 'exposure', enabled: true, stops: 0 }),
  },
  'white-balance': {
    get label() {
      return m.studio_effect_white_balance()
    },
    create: () => ({ effect: 'white-balance', enabled: true, temperature: 0, tint: 0 }),
  },
  'hue-saturation': {
    get label() {
      return m.studio_effect_hue_saturation()
    },
    create: () => ({
      effect: 'hue-saturation',
      enabled: true,
      hue: 0,
      saturation: 0,
      lightness: 0,
    }),
  },
  'palette-fit': {
    get label() {
      return m.studio_effect_palette_fit()
    },
    create: () => ({
      effect: 'palette-fit',
      enabled: true,
      look: 'fitted',
      space: 'oklab',
      strength: 1,
      curves: null,
    }),
  },
  recolour: {
    get label() {
      return m.studio_effect_recolour()
    },
    create: () => ({ effect: 'recolour', enabled: true, strength: 1, recipe: null }),
  },
}

export const EFFECT_KINDS = Object.keys(EFFECTS) as EffectKind[]

/** Kinds the add-effect menu offers; legacy kinds stay loadable but cannot be added. */
export const ADDABLE_KINDS = EFFECT_KINDS.filter((kind) => kind !== 'recolour')

/** The working spaces a palette-fit step can analyse in, with their select labels. */
export const FIT_SPACES = [
  { id: 'oklab', label: 'OKLab' },
  { id: 'cielab', label: 'CIELab' },
] as const
