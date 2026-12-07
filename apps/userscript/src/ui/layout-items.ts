import { emptyDocks, ITEM_SIZES, type ItemSize, type StageLayout } from '@caelestis/shared'

/**
 * The controls and widgets on Wplace's map stage that edit layout arranges: Wplace's own, matched
 * by their English labels or by structure, and Caelestis's, by id. A Wplace control that doesn't
 * match (another language, or one Caelestis doesn't know yet) is no layout item, and stays where
 * Wplace puts it.
 */
export interface LayoutItem {
  readonly id: string
  readonly label: string
  readonly owner: 'wplace' | 'caelestis'
  readonly kind: 'control' | 'widget'
  /** The sizes it can take, and the one its owner draws it at. */
  readonly sizes: readonly ItemSize[]
  readonly size: ItemSize
  /** Selects the element the layout positions. */
  readonly box: string
  /** Selects the child that scales, where scaling the whole box would scale its popup too. */
  readonly scales?: string
  /** Paint and the Caelestis button are always on screen. */
  readonly hideable: boolean
}

/** Wplace's map stage. Its docks are this element's children; the paint drawer is one too. */
const STAGE = '.disable-pinch-zoom'

const byTooltip = (tooltip: string) =>
  `${STAGE} > :not(.game-floating-panel) button[data-tooltip="${tooltip}"]`

const wplace = (
  id: string,
  label: string,
  size: ItemSize,
  box = byTooltip(label),
  more: Partial<LayoutItem> = {},
): LayoutItem => ({
  id,
  label,
  owner: 'wplace',
  kind: 'control',
  sizes: ITEM_SIZES,
  size,
  box,
  hideable: true,
  ...more,
})

export const LAYOUT_ITEMS: readonly LayoutItem[] = [
  wplace('w-info', 'Info', 's'),
  wplace('w-zoom-in', 'Zoom in', 's'),
  wplace('w-zoom-out', 'Zoom out', 's'),
  // Signed out only. It has no label, so it matches by place: the top-right dock's first button.
  wplace('w-login', 'Log in', 'm', `${STAGE} > .right-safe-2 > .flex-col > button.btn-primary`, {
    sizes: ['m'],
  }),
  // The dropdown moves as a whole so its panel stays under the button; only the button scales.
  wplace('w-profile', 'Profile', 'l', `${STAGE} .dropdown:has(> [data-tooltip="Show profile"])`, {
    sizes: ['m', 'l'],
    scales: '[data-tooltip="Show profile"]',
  }),
  // Store carries its sale in its label, so it matches by prefix.
  wplace(
    'w-store',
    'Store',
    'm',
    `${STAGE} > :not(.game-floating-panel) button[data-tooltip^="Store"]`,
  ),
  wplace('w-leaderboard', 'Leaderboard', 'm'),
  wplace('w-search', 'Search', 'm'),
  wplace('w-alliance', 'Alliance', 'm'),
  wplace('w-overlays', 'Overlays', 'm'),
  wplace('w-settings', 'Settings', 'l'),
  wplace('w-favourites', 'Favorite places', 'l'),
  // The palette and paint drawer aren't items: they open above Paint wherever it is.
  wplace('w-paint', 'Paint', 'l', `${STAGE} button:has(> .paint-button-content)`, {
    hideable: false,
  }),
  wplace('w-welcome', 'What is Wplace?', 'l', `${STAGE} button:has(> .what-is-wplace-globe)`, {
    sizes: ['l'],
  }),
  {
    id: 'c-menu',
    label: 'Caelestis',
    owner: 'caelestis',
    kind: 'control',
    sizes: ITEM_SIZES,
    size: 'm',
    box: '#caelestis-rail-button',
    hideable: false,
  },
  {
    id: 'c-countdown',
    label: 'Charge countdown',
    owner: 'caelestis',
    kind: 'widget',
    sizes: ITEM_SIZES,
    size: 'm',
    box: '#caelestis-charge-forecast',
    hideable: true,
  },
]

export const layoutItem = new Map(LAYOUT_ITEMS.map((item) => [item.id, item]))

/**
 * Wplace as Wplace draws it, with the Caelestis button under its rail and the countdown above
 * Paint, where Caelestis already puts them. Items at these spots keep their owner's placement.
 */
export const DEFAULT_LAYOUT: StageLayout = {
  docks: {
    ...emptyDocks(),
    tl: [['w-info', 'w-zoom-in', 'w-zoom-out']],
    tr: [
      [
        'w-login',
        'w-profile',
        'w-store',
        'w-leaderboard',
        'w-search',
        'w-alliance',
        'w-overlays',
        'c-menu',
      ],
    ],
    bl: [['w-settings']],
    br: [['w-favourites']],
    b: [['w-paint', 'w-welcome'], ['c-countdown']],
  },
  floating: {},
  hidden: [],
  sizes: Object.fromEntries(LAYOUT_ITEMS.map((item) => [item.id, item.size])),
}
