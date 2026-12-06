import type { Element, ElementContent, Root } from 'hast'
import { describe, expect, it } from 'vitest'
import { rehypeGlyphs } from './glyphs.js'

const text = (value: string): ElementContent => ({ type: 'text', value })
const element = (tagName: string, children: ElementContent[]): Element => ({
  type: 'element',
  tagName,
  properties: {},
  children,
})

/** What a reader gets from each node: the screen-reader label for a glyph, text otherwise. */
const read = (nodes: ElementContent[]): string[] =>
  nodes.map((node) => {
    if (node.type === 'text') return node.value
    if (node.type !== 'element') return ''
    const className = node.properties.className
    if (Array.isArray(className) && className.includes('glyph')) {
      return `[${read(node.children).join('')}]`
    }
    return read(node.children).join('')
  })

describe('rehypeGlyphs', () => {
  it('draws each token with its answer for screen readers and keeps a caveat as text', () => {
    const cell = element('td', [text(':unknown: Chrome only, :yes: and :no:')])
    rehypeGlyphs()({ type: 'root', children: [element('table', [element('tr', [cell])])] })

    expect(read(cell.children)).toEqual([
      '[Not stated]',
      ' Chrome only, ',
      '[Yes]',
      ' and ',
      '[No]',
    ])
    const svg = (cell.children[0] as Element).children[0] as Element
    expect(svg.properties).toMatchObject({ ariaHidden: 'true', shapeRendering: 'crispEdges' })
  })

  it('leaves tokens in code and unknown names as written', () => {
    const code = element('code', [text(':yes:')])
    const paragraph = element('p', [text(':maybe: '), code])
    const tree: Root = { type: 'root', children: [paragraph] }
    rehypeGlyphs()(tree)

    expect(read(paragraph.children)).toEqual([':maybe: ', ':yes:'])
  })
})
