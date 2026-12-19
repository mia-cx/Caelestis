import { Window } from 'happy-dom'
import { render } from 'svelte/server'
import { expect, test } from 'vitest'
import LegalDocument from '#lib/legal/LegalDocument.svelte'
import Archive from './archive/+page.svelte'
import Palettes from './tools/palettes/+page.svelte'

/** Parses the server-rendered HTML. The tests stay in Node so Svelte renders with its server build. */
const { document, NodeFilter } = new Window()

const oneSpace = (text: string): string => text.replace(/\s+/g, ' ')

/**
 * Sentences with links and control names in them stay whole in the catalog so translations can
 * move those elements. These pin the English as HTML renders it: the paragraph or list item whose
 * text starts with `start`, without Svelte's comment anchors and scoping classes, and with each run
 * of whitespace read as one space.
 */
const block = (body: string, start: string): string => {
  const page = document.createElement('template')
  page.innerHTML = body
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
  const found = [...page.content.querySelectorAll('p, li')].find((element) =>
    oneSpace(element.textContent ?? '')
      .trim()
      .startsWith(start),
  )
  if (found === undefined) throw new Error(`No paragraph starts “${start}”`)
  return oneSpace(found.outerHTML)
}

test('the archive page reads as before', () => {
  const { body } = render(Archive)
  expect(block(body, 'Drag the timeline')).toBe(
    '<p>Drag the timeline back until you see it again. Pause there to save a PNG or send a friend a link to that spot in time. For older artwork, turn on the daily snapshots from <a href="https://wplace.eralyon.net/">Wplace Daily Archives</a> by Hugi-R in <strong>Layers</strong>.</p>',
  )
  expect(block(body, 'Choose')).toBe(
    '<p>Choose <strong>Share or download</strong> and draw a box around your art. Switch to <strong>Download</strong>, then pick <strong>Animation</strong> and <strong>GIF</strong>. Set the dates a week apart, leave <strong>Length</strong> at ten seconds and choose <strong>Download GIF</strong>.</p>',
  )
  expect(block(body, 'You can replay')).toBe(
    '<p class="close-copy">You can replay and export without an account or extension. To follow <a href="/alliances/">your alliance’s templates</a> alongside a progress graph, <a href="/frontend/">try the demo dashboard</a>.</p>',
  )
})

test('the palette steps read as before', () => {
  const { body } = render(Palettes)
  expect(block(body, 'In Aseprite')).toBe(
    '<li>In <a href="https://www.aseprite.org/">Aseprite</a>, open the menu above the colour palette and choose <b>Load Palette</b>.</li>',
  )
  expect(block(body, 'For Photoshop')).toBe(
    '<p>For Photoshop, Procreate, Paint.NET and other apps, open <a href="https://ditherette.mia.cx/">Ditherette</a>, pick the Wplace palette and choose <b>Export</b>.</p>',
  )
})

test('an old or upcoming policy links the current one as before', () => {
  const version = (date: string) => ({
    policy: 'privacy',
    version: date,
    title: 'Privacy Policy',
    summary: 'A summary.',
    html: '<p>Text.</p>',
  })
  const policy = {
    slug: 'privacy',
    current: version('2026-01-01'),
    versions: [version('2027-01-01'), version('2026-01-01'), version('2025-01-01')],
  }
  const shown = (date: string) =>
    render(LegalDocument, { props: { policy, shown: version(date) } }).body

  expect(block(shown('2027-01-01'), 'Takes effect')).toBe(
    '<p class="text-muted">Takes effect on 1 January 2027. Until then, the <a href="/legal/privacy/">current privacy policy</a> applies.</p>',
  )
  expect(block(shown('2025-01-01'), 'In effect from')).toBe(
    '<p class="text-muted">In effect from 1 January 2025 until a newer version replaced it. Read the <a href="/legal/privacy/">current privacy policy</a>.</p>',
  )
})
