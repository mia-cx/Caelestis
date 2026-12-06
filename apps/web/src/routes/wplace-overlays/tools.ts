import { DOCS_PATH, STORES } from '#lib/site.js'

/**
 * The rows of /wplace-overlays/: Wplace's own overlays first, as the baseline, then the mods in
 * alphabetical order. Every fact about another tool comes from that tool's own pages, listed in
 * `sources` and read on `CHECKED_ON`; a cell its pages don't answer is `unknown`. Re-check every
 * tool when you change the date.
 */

export const CHECKED_ON = '6 December 2026'

/** The grid's columns, in order. Consecutive criteria of one group share a group heading. */
export const CRITERIA = {
  chrome: { group: 'Install', label: 'Chrome' },
  firefox: { group: 'Install', label: 'Firefox' },
  edge: { group: 'Install', label: 'Edge' },
  safari: { group: 'Install', label: 'Safari' },
  android: { group: 'Install', label: 'Android' },
  ios: { group: 'Install', label: 'iPhone and iPad' },
  palette: { group: 'Templates', label: 'Image to palette' },
  dithering: { group: 'Templates', label: 'Dithering' },
  owned: { group: 'Templates', label: 'Owned colours only' },
  several: { group: 'Templates', label: 'Several at once' },
  blueMarble: { group: 'Templates', label: 'Imports Blue Marble' },
  wplaceFile: { group: 'Templates', label: 'Imports .wplace' },
  wrongPixels: { group: 'Painting', label: 'Wrong-pixel markers' },
  fixedMarkers: { group: 'Painting', label: 'Markers keep their size' },
  oneColour: { group: 'Painting', label: 'One colour at a time' },
  counts: { group: 'Painting', label: 'Progress counts' },
  history: { group: 'Painting', label: 'Progress history' },
  sharing: { group: 'Alliance', label: 'Sharing' },
  presence: { group: 'Alliance', label: 'Painters live' },
  openSource: { group: 'Project', label: 'Open source' },
  free: { group: 'Project', label: 'Free' },
  updated: { group: 'Project', label: 'Updated in 2026' },
  manual: { group: 'Project', label: 'Never paints for you' },
} as const

export type Criterion = keyof typeof CRITERIA
export const CRITERION_KEYS = Object.keys(CRITERIA) as Criterion[]

/** `unknown` means the tool's own pages don't say. */
export type Answer = 'yes' | 'no' | 'unknown'

/** One cell of the grid. A note is the caveat the bare answer would hide. */
export interface Cell {
  readonly answer: Answer
  readonly note?: string | undefined
}

export interface Tool {
  readonly name: string
  readonly id: string
  readonly about: string
  readonly drawback: string
  readonly cells: Readonly<Record<Criterion, Cell>>
  readonly sources: readonly { readonly label: string; readonly href: string }[]
}

const answer =
  (value: Answer) =>
  (note?: string): Cell => ({ answer: value, note })
const yes = answer('yes')
const no = answer('no')
const unknown = answer('unknown')

const docs = (path: string) => `${DOCS_PATH}${path}/`

// Notes several cells share, worded once.
const USERSCRIPT = 'As a userscript'
const BLUE_MARBLE_MOBILE =
  'Blue Marble’s README says it works on mobile devices, without naming them'
const TEMPLATE_MANAGER_MOBILE =
  'Template Manager’s README claims mobile support, without naming devices'

export const TOOLS: readonly Tool[] = [
  {
    name: 'Wplace (built in)',
    id: 'wplace',
    about:
      'Wplace’s own overlays, under Overlays on the map once you log in. Upload a PNG, WebP, JPG, ORA or PSD file, or a .wplace share file, and Wplace converts it to its palette. In paint mode it marks wrong pixels with a red X and missing ones with a grey question mark, can show only the colour selected in the palette, and counts the pixels left of each colour. You share an overlay by exporting a .wplace file, and alliance members with the permission share artwork through the alliance’s overlay library.',
    drawback:
      'An overlay is at most 4,096 pixels on a side, the limit its patch notes give for personal and alliance overlays.',
    cells: {
      chrome: yes(),
      firefox: yes(),
      edge: yes(),
      safari: yes(),
      android: yes('Wplace also has an Android app'),
      ios: yes(),
      palette: yes(),
      dithering: yes(),
      owned: unknown(),
      several: unknown(),
      blueMarble: unknown(),
      wplaceFile: yes(),
      wrongPixels: yes('A red X on wrong pixels, a grey question mark on missing ones'),
      fixedMarkers: unknown(),
      oneColour: yes(),
      counts: yes('Remaining pixels and percentage for every colour'),
      history: unknown(),
      sharing: yes('Through the alliance overlay library, or as a .wplace file'),
      presence: unknown(),
      openSource: unknown(),
      free: unknown(),
      updated: yes('Overlay changes in v1.7.22 and v1.7.23, released after 1 November 2026'),
      manual: yes(),
    },
    sources: [
      { label: 'Overlays guide', href: 'https://wplace.live/guides/overlays' },
      { label: 'Patch notes', href: 'https://wplace.live/patch-notes' },
      {
        label: 'patch notes on 1 November 2026',
        href: 'https://web.archive.org/web/20261101174923/https://wplace.live/patch-notes',
      },
      {
        label: 'Wplace modding guide: Upload an alliance template',
        href: 'https://build.wikiplace.live/api/my-alliance/templates/create-alliance-template/',
      },
    ],
  },
  {
    name: 'Blue Marble',
    id: 'blue-marble',
    about:
      'The best-known Wplace overlay. The userscript lays a PNG or WEBP image on the canvas at the coordinates you enter, counts correct and wrong pixels, and hides the colours you are not painting. Wplace’s own overlays convert an image to the palette on upload; Blue Marble does not, and its website recommends an outside converter.',
    drawback:
      'Since 1 December 2026 its README opens with "This project is currently unmaintained."',
    cells: {
      chrome: yes(USERSCRIPT),
      firefox: yes('As a userscript; its README says some Firefox versions work and some don’t'),
      edge: yes(USERSCRIPT),
      safari: yes(USERSCRIPT),
      android: unknown(BLUE_MARBLE_MOBILE),
      ios: unknown(BLUE_MARBLE_MOBILE),
      palette: no('Blue Marble’s site recommends an outside converter'),
      dithering: no(),
      owned: no(),
      several: unknown(),
      blueMarble: unknown(),
      wplaceFile: unknown(),
      wrongPixels: unknown(
        'Blue Marble counts wrong pixels; its pages don’t describe marking them',
      ),
      fixedMarkers: unknown(),
      oneColour: yes(),
      counts: yes(),
      history: unknown(),
      sharing: unknown(),
      presence: unknown(),
      openSource: yes('MPL-2.0'),
      free: yes(),
      updated: yes('0.96.0 on 1 December 2026'),
      manual: yes(),
    },
    sources: [
      { label: 'GitHub README', href: 'https://github.com/SwingTheVine/Wplace-BlueMarble' },
      { label: 'bluemarble.lol', href: 'https://bluemarble.lol/' },
    ],
  },
  {
    name: 'Caelestis',
    id: 'caelestis',
    about:
      'Our extension and userscript. The template studio turns an image into a template, you keep any number of templates in folders, and crosshair markers find wrong and unpainted pixels. Next to Wplace’s own overlays, it adds markers that keep their size zoomed out, imports Blue Marble exports at their saved positions, and with a server lets an alliance share templates and claims, see each other’s viewports and drafts live, and follow progress and timelapses on the web dashboard. It reads your Wplace personal and alliance templates, so they stay in its library. A Safari extension for Mac, iPhone and iPad is in the works; until then the userscript runs in Safari on iPhone and iPad through the Userscripts app.',
    drawback:
      'Sharing with an alliance needs a Caelestis server, and someone in the alliance has to run it with Docker or on Cloudflare.',
    cells: {
      chrome: yes(),
      firefox: yes(),
      edge: yes(USERSCRIPT),
      safari: yes('In the works; the userscript works today'),
      android: yes('Firefox for Android'),
      ios: yes('Through the Userscripts app'),
      palette: yes(),
      dithering: yes(),
      owned: yes(),
      several: yes(),
      blueMarble: yes(),
      wplaceFile: yes(),
      wrongPixels: yes(),
      fixedMarkers: yes(),
      oneColour: yes(),
      counts: yes(),
      history: yes('With a Caelestis server, on the web dashboard'),
      sharing: yes('Live, on a Caelestis server someone in the alliance runs'),
      presence: yes('With a Caelestis server'),
      openSource: yes('MCX License, based on MPL-2.0'),
      free: yes(),
      updated: yes('1.14.0 on 2 December 2026'),
      manual: yes(),
    },
    sources: [
      { label: 'Install guide', href: docs('start-here/install') },
      { label: 'Templates', href: docs('use-caelestis/templates') },
      { label: 'Template studio', href: docs('use-caelestis/template-studio') },
      { label: 'Overlay and painting', href: docs('use-caelestis/overlay-and-painting') },
      {
        label: 'Progress and collaboration',
        href: docs('use-caelestis/progress-and-collaboration'),
      },
      { label: 'Self-hosting', href: docs('run-a-server/self-hosting') },
      { label: 'Chrome Web Store', href: STORES.chrome },
      { label: 'Firefox Add-ons', href: STORES.firefox },
    ],
  },
  {
    name: 'Mr. Wplace',
    id: 'mr-wplace',
    about:
      'A toolkit as much as an overlay. Templates sit in layers with dithering and image adjustments, and around them come paint refill notifications, bookmarks, text drawing, and tile snapshots. It imports Skirk Marble template JSON. Next to Wplace’s own overlays, its clearest addition is the snapshots: save a tile, then show its past state on the map to repair griefed art.',
    drawback: 'On iPhone its README sends you to the Orion browser rather than Safari.',
    cells: {
      chrome: yes(),
      firefox: yes(),
      edge: yes(),
      safari: unknown(),
      android: yes('Edge Canary or Firefox Nightly'),
      ios: yes('Through the Orion browser'),
      palette: yes(),
      dithering: yes('Bayer matrix'),
      owned: unknown(),
      several: yes('As layers'),
      blueMarble: unknown('Mr. Wplace imports Skirk Marble template JSON'),
      wplaceFile: unknown(),
      wrongPixels: yes('Greys unpainted pixels'),
      fixedMarkers: unknown('Mr. Wplace has giant cross, diamond and ring modes'),
      oneColour: yes(),
      counts: yes(),
      history: yes('Tile snapshots you save'),
      sharing: yes('As images with their location'),
      presence: unknown(),
      openSource: yes('MPL-2.0'),
      free: yes(),
      updated: yes('2.17.5 on 4 December 2026'),
      manual: unknown(),
    },
    sources: [
      { label: 'GitHub README', href: 'https://github.com/C20-40A/mr-wplace' },
      {
        label: 'Chrome Web Store',
        href: 'https://chromewebstore.google.com/detail/mr-wplace/klbcmpogekmdckegggoapdjjlehonnej',
      },
      {
        label: 'Firefox Add-ons',
        href: 'https://addons.mozilla.org/en-US/firefox/addon/mr-wplace/',
      },
    ],
  },
  {
    name: 'Wplace Gliz',
    id: 'wplace-gliz',
    about:
      'A fork of Blue Marble that adds conversion to the Wplace palette with optional dithering, saved templates, wrong-pixel highlighting, and a palette that shows only the colours a template uses. You share a template as an image with its coordinates in the file name. Wplace’s own overlays now convert, mark and count too; Gliz adds a background colour you choose behind the template.',
    drawback: 'It has no Chrome Web Store listing, so on Chrome you install it as a userscript.',
    cells: {
      chrome: yes(USERSCRIPT),
      firefox: yes(),
      edge: yes(),
      safari: unknown(),
      android: yes('Firefox, or Edge Canary by extension ID'),
      ios: unknown(),
      palette: yes(),
      dithering: yes(),
      owned: unknown('Gliz can leave out premium colours'),
      several: unknown('Gliz saves many templates'),
      blueMarble: unknown(),
      wplaceFile: unknown(),
      wrongPixels: yes(),
      fixedMarkers: unknown(),
      oneColour: unknown(),
      counts: yes(),
      history: unknown(),
      sharing: yes('An image with its coordinates in the file name'),
      presence: unknown(),
      openSource: yes('MPL-2.0'),
      free: yes(),
      updated: yes('1.76.0 on 10 April 2026'),
      manual: unknown(),
    },
    sources: [
      { label: 'GitHub README', href: 'https://github.com/yui-ho/WPlace-GGliz' },
      {
        label: 'Firefox Add-ons',
        href: 'https://addons.mozilla.org/en-US/firefox/addon/wplace-gliz-overlay-extension/',
      },
    ],
  },
  {
    name: 'wplace.live Template Manager',
    id: 'template-manager',
    about:
      'A userscript its author built because Blue Marble lacked what their alliance needed: several templates, built-in colour matching and resizing, showing only chosen colours, and exported images that carry the template’s name and coordinates. Wplace’s own overlays now do most of this too: they convert images, show one colour, and export a share file that keeps its position.',
    drawback:
      'Its last update was on 3 February 2026, and its README says only Tampermonkey is tested.',
    cells: {
      chrome: yes(USERSCRIPT),
      firefox: unknown(),
      edge: unknown(),
      safari: unknown(),
      android: unknown(TEMPLATE_MANAGER_MOBILE),
      ios: unknown(TEMPLATE_MANAGER_MOBILE),
      palette: yes(),
      dithering: unknown(),
      owned: unknown(),
      several: yes(),
      blueMarble: unknown(),
      wplaceFile: unknown(),
      wrongPixels: unknown(),
      fixedMarkers: unknown(),
      oneColour: yes(),
      counts: unknown(),
      history: unknown(),
      sharing: yes('Exported images carry the name and coordinates'),
      presence: unknown(),
      openSource: yes('Greasy Fork lists MIT'),
      free: yes(),
      updated: yes('1.11.1 on 3 February 2026'),
      manual: yes(),
    },
    sources: [
      { label: 'GitHub README', href: 'https://github.com/CedricKassen/wplace-template-manager' },
      {
        label: 'Greasy Fork',
        href: 'https://greasyfork.org/en/scripts/546388-wplace-live-template-manager',
      },
    ],
  },
]

/** Every distinct note, numbered in reading order: across each row, then down the rows. */
export const NOTES: readonly string[] = [
  ...new Set(TOOLS.flatMap((tool) => CRITERION_KEYS.flatMap((key) => tool.cells[key].note ?? []))),
]
