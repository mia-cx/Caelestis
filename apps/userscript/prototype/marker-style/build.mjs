// PROTOTYPE, throwaway: inline the panel's harvested styles into one self-contained index.html.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, name), 'utf8')
writeFileSync(
  join(here, 'index.html'),
  read('source.html')
    .replace('/*FONT*/', () => read('harvest/font.css'))
    // The panel's popout dialog sizes itself to the viewport; the prototype never opens it, and an
    // inline preview frame that grows to fit its page cannot hold a viewport-sized rule.
    .replace('/*PANEL_CSS*/', () =>
      read('harvest/panel.css')
        .replace(/(\d+(?:\.\d+)?)[dsl]?vh\b/g, (_, n) => `${n * 8}px`)
        // The harvest predates the hover fix in AppearanceEditor and PixelPreset: a hover colour
        // defined from itself is invalid and drops the border. Apply the fixed rules.
        .replace(
          /(\.(?:choice|pixel-preset)\.svelte-\w+ \{)--button-colour: ([^;]*);/g,
          '$1--button-base-colour: $2;--button-colour: var(--button-base-colour);',
        )
        .replace(/(\.(?:choice|pixel-preset)\.active\.svelte-\w+ \{)--button-colour:/g, '$1--button-base-colour:')
        .replace(/(:hover \{--button-colour: color-mix\(in oklab, )var\(--button-colour\)/g, '$1var(--button-base-colour)'),
    )
    .replace('/*TOKENS*/', () => read('harvest/tokens.css').replace(/\n/g, ' ')),
)
console.log('index.html written')
