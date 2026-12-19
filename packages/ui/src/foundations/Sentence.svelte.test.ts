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

/** The rendered markup, without Svelte's comment anchors. */
const html = (): string => {
  const copy = document.body.cloneNode(true)
  const comments = document.createTreeWalker(copy, NodeFilter.SHOW_COMMENT)
  const found: Node[] = []
  while (comments.nextNode()) found.push(comments.currentNode)
  for (const comment of found) comment.parentNode?.removeChild(comment)
  return (copy as HTMLElement).innerHTML
}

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

it('reads a name that holds the slot delimiters as words', () => {
  // A server or lobby name is free text, and can hold any character.
  const name = '\uE000docs\uE001 \uE000\uE001'
  const text = `${slot('docs')} by ${name}`
  component = mount(Sentence, { target: document.body, props: { text, elements: { docs: link } } })
  flushSync()

  expect(html()).toBe(`<a href="/docs/">the docs</a> by ${name}`)
})
