import * as m from '@caelestis/i18n/messages'
/**
 * Tools for Wplace painters that work without the extension, grouped by what the painter is doing.
 * `/tools/` lists them; the ones on this site are also in the sitemap.
 */

import { ARCHIVE_URL } from './site.js'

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

export const DITHERETTE_URL = 'https://ditherette.mia.cx/'
export const ASEPRITE_URL = 'https://www.aseprite.org/'

// Getters, so the listing reads each message in the language the page shows now.
export const TOOL_GROUPS: readonly ToolGroup[] = [
  {
    get heading() {
      return m.tools_watch_map()
    },
    tools: [
      {
        name: 'Wplace Museum',
        get blurb() {
          return m.tools_museum_blurb()
        },
        href: ARCHIVE_URL,
      },
    ],
  },
  {
    get heading() {
      return m.tools_make_template()
    },
    tools: [
      {
        name: 'Ditherette',
        get blurb() {
          return m.tools_ditherette_blurb()
        },
        href: DITHERETTE_URL,
      },
      {
        name: 'Aseprite',
        get blurb() {
          return m.tools_aseprite_blurb()
        },
        href: ASEPRITE_URL,
      },
      {
        get name() {
          return m.palettes_title()
        },
        get blurb() {
          return m.tools_palettes_blurb()
        },
        href: '/tools/palettes/',
      },
    ],
  },
  {
    get heading() {
      return m.tools_plan()
    },
    tools: [
      {
        get name() {
          return m.finish_title()
        },
        get blurb() {
          return m.tools_finish_blurb()
        },
        href: '/tools/finish-time/',
      },
      {
        get name() {
          return m.feature_level_calculator()
        },
        get blurb() {
          return m.tools_level_blurb()
        },
        href: '/tools/level/',
      },
      {
        get name() {
          return m.paint_at_once_title()
        },
        get blurb() {
          return m.tools_paint_at_once_blurb()
        },
        href: '/tools/paint-at-once/',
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
