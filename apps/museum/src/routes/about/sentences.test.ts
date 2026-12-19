import { render } from 'svelte/server'
import { expect, test } from 'vitest'
import About from './+page.svelte'

/**
 * Sentences with links in them stay whole in the catalog so translations can move the links. This
 * pins the English as HTML renders it: Svelte's markers and scoping classes dropped, and each run
 * of whitespace read as one space.
 */
test('the About page links read as before', () => {
  const paragraphs =
    render(About)
      .body.replace(/<!--.*?-->/g, '')
      .replace(/ class="svelte-\w+"/g, '')
      .replace(/ svelte-\w+"/g, '"')
      .replace(/\s+/g, ' ')
      .match(/<p[ >].*?<\/p>/g) ?? []

  expect(paragraphs).toContain(
    '<p><a href="/">Open the map</a> in Wplace Museum, a free archive of the Wplace canvas. Paste a Wplace link into the search box, or search for your town. Drag the timeline back to when you painted. For older dates, open Layers and turn on the daily snapshots from Eralyon.</p>',
  )
  expect(paragraphs).toContain(
    '<p class="credits">We record the <a href="https://wplace.live/">Wplace</a> canvas. Our collection also includes historical snapshots from <a href="https://wplace.eralyon.net">Eralyon</a> (<a href="https://github.com/Hugi-R/wplace-daily-archives">Hugi-R</a>), <a href="https://github.com/samuelscheit/wplace-archive">Samuel Scheit</a>, <a href="https://archive.snowpity.lol/">Snowpity</a> and <a href="https://github.com/murolem/wplace-archives">murolem</a> (via <a href="https://github.com/bczhc/wplace-diffs">bczhc’s compact archive</a>).</p>',
  )
})
