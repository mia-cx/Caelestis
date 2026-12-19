/**
 * Translated sentences that hold an element, such as a link or a control's name.
 *
 * The catalog keeps each sentence whole, with a `{placeholder}` where the element goes, so a
 * translation can move it. Fill each such placeholder with `slot(name)`, then render the parts in
 * order: `Sentence.svelte` does this for Svelte, `sentenceParts` for plain DOM.
 */

/**
 * Marks each slot. Names such as a server's are free text and can hold any character, so the
 * marker carries a token chosen at load: no name can spell one. Never part of the output.
 */
const TOKEN = Math.random().toString(36).slice(2)
const SLOT = new RegExp(`\\uE000${TOKEN}:([^\\uE001]*)\\uE001`)

/** The stand-in for the element named `name`. */
export const slot = (name: string): string => `\uE000${TOKEN}:${name}\uE001`

/** A run of the sentence's own words, or the element a slot names. */
export type SentencePart = string | { readonly slot: string }

/** `sentence` split at its slots, in order, without empty runs of words. */
export const sentenceParts = (sentence: string): SentencePart[] =>
  sentence.split(SLOT).flatMap((part, index): SentencePart[] => {
    // Splitting at a capture group puts each slot's name at the odd indices.
    if (index % 2 === 1) return [{ slot: part }]
    return part === '' ? [] : [part]
  })
