import { Window } from 'happy-dom'
import { render } from 'svelte/server'
import { expect, test } from 'vitest'
import About from './+page.svelte'

/** Parses the server-rendered HTML. The tests stay in Node so Svelte renders with its server build. */
const { document, NodeFilter } = new Window()

/**
 * Sentences with links in them stay whole in the catalog so translations can move the links. This
 * pins the English as HTML renders it: each paragraph without Svelte's comment anchors and scoping
 * classes, and with each run of whitespace read as one space.
 */
test('the About page links read as before', () => {
  const page = document.createElement('template')
  page.innerHTML = render(About).body
  const comments = document.createTreeWalker(page.content, NodeFilter.SHOW_COMMENT)
  const anchors = []
  for (let node = comments.nextNode(); node !== null; node = comments.nextNode()) anchors.push(node)
  for (const anchor of anchors) anchor.parentNode?.removeChild(anchor)
  for (const element of page.content.querySelectorAll('[class]')) {
    for (const name of [...element.classList]) {
      if (name.startsWith('svelte-')) element.classList.remove(name)
    }
    if (element.classList.length === 0) element.removeAttribute('class')
  }
  const paragraphs = [...page.content.querySelectorAll('p')].map((p) =>
    p.outerHTML.replace(/\s+/g, ' '),
  )

  expect(paragraphs).toContain(
    '<p><a href="/">Open the map</a> in Wplace Museum, a free archive of the Wplace canvas. Paste a Wplace link into the search box, or search for your town. Drag the timeline back to when you painted. For older dates, open Layers and turn on the daily snapshots from Eralyon.</p>',
  )
  expect(paragraphs).toContain(
    '<p class="credits">We record the <a href="https://wplace.live/">Wplace</a> canvas. Our collection also includes historical snapshots from <a href="https://wplace.eralyon.net">Eralyon</a> (<a href="https://github.com/Hugi-R/wplace-daily-archives">Hugi-R</a>), <a href="https://github.com/samuelscheit/wplace-archive">Samuel Scheit</a>, <a href="https://archive.snowpity.lol/">Snowpity</a> and <a href="https://github.com/murolem/wplace-archives">murolem</a> (via <a href="https://github.com/bczhc/wplace-diffs">bczhc’s compact archive</a>).</p>',
  )
})
