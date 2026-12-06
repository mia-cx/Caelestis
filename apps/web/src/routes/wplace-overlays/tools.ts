import { DOCS_PATH, STORES } from '#lib/site.js'

/**
 * The overlays on /wplace-overlays/, in alphabetical order. Every fact about another tool comes
 * from that tool's own pages, listed in `sources` and read on `CHECKED_ON`; a cell its pages don't
 * answer says "Not stated". Re-check every tool when you change the date.
 */

export const CHECKED_ON = '6 December 2026'

export const CRITERIA = {
  install: 'Install',
  palette: 'Image to palette',
  templates: 'Several templates',
  wrongPixels: 'Wrong pixels',
  sharing: 'Alliance sharing',
  progress: 'Progress over time',
  source: 'Source code',
  price: 'Price',
  updated: 'Last update',
} as const

export interface Tool {
  readonly name: string
  readonly id: string
  readonly about: string
  readonly drawback: string
  readonly cells: Readonly<Record<keyof typeof CRITERIA, string>>
  readonly sources: readonly { readonly label: string; readonly href: string }[]
}

const docs = (path: string) => `${DOCS_PATH}${path}/`

export const TOOLS: readonly Tool[] = [
  {
    name: 'Blue Marble',
    id: 'blue-marble',
    about:
      'The best-known Wplace overlay. The userscript lays a PNG or WEBP image on the canvas at the coordinates you enter, counts correct and wrong pixels, and hides the colours you are not painting. It does not convert images to the palette: its website recommends an outside converter.',
    drawback:
      'Since 1 December 2026 its README opens with "This project is currently unmaintained."',
    cells: {
      install: 'Userscript (Tampermonkey); its README says it works on phones',
      palette: 'Not built in; its site points to an outside converter',
      templates: 'Not stated',
      wrongPixels: 'Counts correct and wrong pixels; hides colours',
      sharing: 'Not stated',
      progress: 'Live counts; history not stated',
      source: 'Open, MPL-2.0',
      price: 'Free',
      updated: '1 Dec 2026 (0.96.0)',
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
      'Our extension and userscript. The template studio turns an image into a template, you keep any number of templates in folders, and crosshair markers find wrong and unpainted pixels. Connected to a server, an alliance shares templates and claims, sees each other’s viewports and drafts live, and follows progress and timelapses on the web dashboard. It imports Blue Marble JSON exports at their saved positions.',
    drawback:
      'Sharing with an alliance needs a Caelestis server, and someone in the alliance has to run it with Docker or on Cloudflare.',
    cells: {
      install:
        'Chrome Web Store, Firefox Add-ons, userscript; iPhone and iPad through the Userscripts app',
      palette: 'Template studio with several dithering algorithms',
      templates: 'Yes, in folders',
      wrongPixels: 'Crosshairs that keep their size at every zoom',
      sharing: 'Live templates, claims, viewports and drafts on a server you run',
      progress: 'Dashboard with per-colour progress, pace and timelapses',
      source: 'Open, MCX License (based on MPL-2.0)',
      price: 'Free',
      updated: '2 Dec 2026 (Chrome Web Store)',
    },
    sources: [
      { label: 'Install guide', href: docs('start-here/install') },
      { label: 'Template studio', href: docs('use-caelestis/template-studio') },
      { label: 'Overlay and painting', href: docs('use-caelestis/overlay-and-painting') },
      {
        label: 'Progress and collaboration',
        href: docs('use-caelestis/progress-and-collaboration'),
      },
      { label: 'Self-hosting', href: docs('run-a-server/self-hosting') },
      { label: 'Chrome Web Store', href: STORES.chrome },
    ],
  },
  {
    name: 'Mr. Wplace',
    id: 'mr-wplace',
    about:
      'A toolkit as much as an overlay. Templates sit in layers with dithering and image adjustments, and around them come paint refill notifications, bookmarks, text drawing, and tile snapshots for restoring griefed art. It imports Skirk Marble template JSON.',
    drawback: 'On iPhone its README sends you to the Orion browser rather than Safari.',
    cells: {
      install:
        'Chrome Web Store, Edge Add-ons, Firefox Add-ons; Android through Edge Canary or Firefox Nightly; iPhone through Orion',
      palette: 'Built in, with Bayer dithering',
      templates: 'Yes, as layers',
      wrongPixels: 'Greys unpainted pixels; giant cross, diamond and ring modes',
      sharing: 'Images with their location',
      progress: 'Remaining pixels, finish estimate, tile snapshots',
      source: 'Open, MPL-2.0',
      price: 'Free',
      updated: '4 Dec 2026 (2.17.5)',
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
      'A fork of Blue Marble that adds conversion to the Wplace palette with optional dithering, saved templates, wrong-pixel highlighting, and a palette that shows only the colours a template uses. You share a template as an image with its coordinates in the file name.',
    drawback: 'It has no Chrome Web Store listing, so on Chrome you install it as a userscript.',
    cells: {
      install: 'Userscript, Edge Add-ons, Firefox Add-ons (desktop and Android)',
      palette: 'Built in, optional dithering',
      templates: 'Saves many; showing several at once not stated',
      wrongPixels: 'Highlights wrong pixels; can show only pending pixels',
      sharing: 'Image with its coordinates in the file name',
      progress: 'Live progress; history not stated',
      source: 'Open, MPL-2.0',
      price: 'Free',
      updated: '10 Apr 2026 (1.76.0)',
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
      'A userscript its author built because Blue Marble lacked what their alliance needed: several templates, built-in colour matching and resizing, showing only chosen colours, and exported images that carry the template’s name and coordinates.',
    drawback:
      'Its last update was on 3 February 2026, and its README says only Tampermonkey is tested.',
    cells: {
      install: 'Userscript, tested with Tampermonkey',
      palette: 'Colour matching built in; dithering not stated',
      templates: 'Yes',
      wrongPixels: 'Not stated; can show only chosen colours',
      sharing: 'Exported images carry name and coordinates',
      progress: 'Not stated',
      source: 'Open on GitHub; Greasy Fork lists MIT',
      price: 'Free',
      updated: '3 Feb 2026 (1.11.1)',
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
