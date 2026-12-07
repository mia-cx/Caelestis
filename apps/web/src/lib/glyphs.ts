import { definePlugin, getCompilerContributions } from '@svartz/core'
import type { Element, ElementContent, Root, RootContent } from 'hast'

/**
 * Pixel-art answer glyphs for comparison tables. A note writes `:yes:`, `:no:` or `:unknown:`,
 * usually alone in a table cell or before a short caveat, and the page draws a crisp check, cross
 * or question mark with the answer as text for screen readers. Code keeps the tokens as written.
 *
 * Each glyph is a 12 by 12 bitmap on FalseType's pixel grid, so at the copy's 18px every glyph
 * pixel is one of the font's pixels.
 */
export const GLYPHS = {
  yes: {
    label: 'Yes',
    bitmap: [
      '............',
      '............',
      '..........##',
      '.........###',
      '........###.',
      '##.....###..',
      '###...###...',
      '.###.###....',
      '..#####.....',
      '...###......',
      '....#.......',
      '............',
    ],
  },
  no: {
    label: 'No',
    bitmap: [
      '............',
      '.##......##.',
      '.###....###.',
      '..###..###..',
      '...######...',
      '....####....',
      '....####....',
      '...######...',
      '..###..###..',
      '.###....###.',
      '.##......##.',
      '............',
    ],
  },
  unknown: {
    label: 'Not stated',
    bitmap: [
      '...######...',
      '..########..',
      '..##....##..',
      '........##..',
      '.......###..',
      '......###...',
      '.....###....',
      '.....##.....',
      '............',
      '.....##.....',
      '.....##.....',
      '............',
    ],
  },
} as const

type GlyphName = keyof typeof GLYPHS

const TOKEN = /:(yes|no|unknown):/g
const GRID = 12

/** One SVG path of the bitmap's filled cells, a rectangle per horizontal run. */
function path(bitmap: readonly string[]): string {
  return bitmap
    .flatMap((row, y) =>
      [...row.matchAll(/#+/g)].map(
        ({ index, 0: run }) => `M${index} ${y}h${run.length}v1h-${run.length}z`,
      ),
    )
    .join('')
}

function glyph(name: GlyphName): Element {
  const { label, bitmap } = GLYPHS[name]
  return {
    type: 'element',
    tagName: 'span',
    properties: { className: ['glyph', `glyph-${name}`] },
    children: [
      {
        type: 'element',
        tagName: 'svg',
        properties: {
          viewBox: `0 0 ${GRID} ${GRID}`,
          ariaHidden: 'true',
          focusable: 'false',
          shapeRendering: 'crispEdges',
        },
        children: [
          { type: 'element', tagName: 'path', properties: { d: path(bitmap) }, children: [] },
        ],
      },
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['sr-only'] },
        children: [{ type: 'text', value: label }],
      },
    ],
  }
}

/** The text split around its tokens, each token replaced by its glyph. */
function split(value: string): ElementContent[] {
  const parts: ElementContent[] = []
  let last = 0
  for (const match of value.matchAll(TOKEN)) {
    if (match.index > last) parts.push({ type: 'text', value: value.slice(last, match.index) })
    parts.push(glyph(match[1] as GlyphName))
    last = match.index + match[0].length
  }
  if (last < value.length) parts.push({ type: 'text', value: value.slice(last) })
  return parts
}

function replace<T extends RootContent | ElementContent>(children: T[]): T[] {
  return children.flatMap((child) => {
    if (child.type === 'text') return split(child.value) as T[]
    if (child.type === 'element' && child.tagName !== 'code' && child.tagName !== 'pre') {
      child.children = replace(child.children)
    }
    return [child]
  })
}

/** The rehype step: draws every glyph token in the note outside code. */
export const rehypeGlyphs = () => (tree: Root) => {
  tree.children = replace(tree.children)
}

/** The Svartz plugin that adds {@link rehypeGlyphs} to a vault's Markdown compiler. */
export const pixelGlyphs = definePlugin(() => ({
  id: 'caelestis:pixel-glyphs',
  transformGfm: {
    run(ctx) {
      getCompilerContributions(ctx).rehypePlugins.push(rehypeGlyphs)
    },
    options: { fatal: true, enforce: 'post' },
  },
}))
