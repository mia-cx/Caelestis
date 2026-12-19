<!--
  @component
  A translated sentence with elements in it, wherever the translation puts them:

  {#snippet docs()}<a href="/docs/">{m.read_docs()}</a>{/snippet}
  <Sentence text={m.see_docs({ docs: slot('docs') })} elements={{ docs }} />
-->
<script lang="ts">
  import type { Snippet } from 'svelte'
  import { sentenceParts } from './sentence.js'

  let {
    text,
    elements,
    words,
  }: {
    /** A message whose element placeholders hold `slot(name)`. */
    text: string
    /** The element each slot names. */
    elements: Record<string, Snippet>
    /** How the sentence's own words render, such as visually hidden; plain text when absent. */
    words?: Snippet<[string]>
  } = $props()

  const element = (name: string): Snippet => {
    const found = elements[name]
    if (found === undefined) throw new Error(`No element for the slot “${name}”`)
    return found
  }
</script>

{#each sentenceParts(text) as part, index (index)}{#if typeof part !== 'string'}{@render element(part.slot)()}{:else if words}{@render words(part)}{:else}{part}{/if}{/each}
