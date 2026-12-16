/**
 * Tools for Wplace painters that work without the extension, grouped by what the painter is doing.
 * `/tools/` lists them; the ones on this site are also in the sitemap.
 */

export interface Tool {
  readonly name: string
  /** What it does, in one line. */
  readonly blurb: string
  /** A path on this site, or an absolute URL elsewhere. */
  readonly href: string
}

export interface ToolGroup {
  readonly heading: string
  readonly tools: readonly Tool[]
}

export const ARCHIVE_URL = 'https://archive.caelest.is/'
export const DITHERETTE_URL = 'https://ditherette.mia.cx/'
export const ASEPRITE_URL = 'https://www.aseprite.org/'

export const TOOL_GROUPS: readonly ToolGroup[] = [
  {
    heading: 'Watch the map',
    tools: [
      {
        name: 'Wplace archive',
        blurb: 'Rewind any corner of the map, and save it as a picture or an animation.',
        href: ARCHIVE_URL,
      },
    ],
  },
  {
    heading: 'Make a template',
    tools: [
      {
        name: 'Ditherette',
        blurb:
          'Turn any image into a template in Wplace colours, sized to the pixels you’ll paint.',
        href: DITHERETTE_URL,
      },
      {
        name: 'Aseprite',
        blurb:
          'A desktop pixel-art editor for drawing templates pixel by pixel. Load a Wplace palette first.',
        href: ASEPRITE_URL,
      },
      {
        name: 'Wplace palettes',
        blurb: 'Every Wplace colour, as a palette file for Aseprite, GIMP, Krita and more.',
        href: '/tools/palettes/',
      },
    ],
  },
  {
    heading: 'Plan your painting',
    tools: [
      {
        name: 'Template finish time',
        blurb: 'How long a group of painters takes to finish a template.',
        href: '/tools/finish-time/',
      },
      {
        name: 'Level calculator',
        blurb: 'Pixels, time and droplets until any level.',
        href: '/tools/level/',
      },
    ],
  },
]

/** The tools pages on this site, listing included. */
export const TOOL_PATHS = [
  '/tools/',
  ...TOOL_GROUPS.flatMap(({ tools }) => tools.map(({ href }) => href)).filter((href) =>
    href.startsWith('/'),
  ),
]
