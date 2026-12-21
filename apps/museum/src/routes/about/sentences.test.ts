import { Window } from 'happy-dom'
import { render } from 'svelte/server'
import { expect, test } from 'vitest'
import About from './+page.svelte'

const { document } = new Window()

test('the About page links the map, storage estimate and each archive to the right source', () => {
  const page = document.createElement('template')
  page.innerHTML = render(About).body
  const links = [...page.content.querySelectorAll('section p a, footer p a')].map((link) => [
    link.textContent,
    link.getAttribute('href'),
  ])

  expect(links).toEqual([
    ['Open the map', '/'],
    [expect.stringContaining('Cloudflare'), 'https://developers.cloudflare.com/r2/pricing/'],
    ['Wplace', 'https://wplace.live/'],
    ['Eralyon', 'https://wplace.eralyon.net'],
    ['Hugi-R', 'https://github.com/Hugi-R/wplace-daily-archives'],
    ['Samuel Scheit', 'https://github.com/samuelscheit/wplace-archive'],
    ['Snowpity', 'https://archive.snowpity.lol/'],
    ['murolem', 'https://github.com/murolem/wplace-archives'],
    ['bczhc’s compact archive', 'https://github.com/bczhc/wplace-diffs'],
  ])
})
