import { createRawSnippet, flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it } from 'vitest'
import { slot } from '../sentence.js'
import Sentence from './Sentence.svelte'

let component: ReturnType<typeof mount> | null = null
afterEach(() => {
  if (component !== null) unmount(component)
  component = null
  document.body.replaceChildren()
})

const link = createRawSnippet(() => ({ render: () => '<a href="/docs/">the docs</a>' }))
const html = () => document.body.innerHTML.replace(/<!--.*?-->/g, '')

it('puts each element where the translated sentence places it', () => {
  // As a translation might order it: the link first, the words after.
  const text = `${slot('docs')} explain how it works.`
  component = mount(Sentence, { target: document.body, props: { text, elements: { docs: link } } })
  flushSync()

  expect(html()).toBe('<a href="/docs/">the docs</a> explain how it works.')
})

it('wraps the words in the given snippet and leaves the element as it is', () => {
  const hidden = createRawSnippet((words: () => string) => ({
    render: () => `<span class="hidden">${words()}</span>`,
  }))
  const text = `Read ${slot('docs')} first`
  component = mount(Sentence, {
    target: document.body,
    props: { text, elements: { docs: link }, words: hidden },
  })
  flushSync()

  expect(html()).toBe(
    '<span class="hidden">Read </span><a href="/docs/">the docs</a><span class="hidden"> first</span>',
  )
})
