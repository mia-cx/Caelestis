<script lang="ts" module>
  import type { Answer } from './tools.js'

  /**
   * The comparison's three answers as pixel art on an 8 by 8 grid, one UI pixel per cell, so each
   * stroke is whole UI pixels thick. Each row is a string: `#` paints a cell.
   */
  const BITMAPS: Record<Answer, readonly string[]> = {
    yes: [
      '........',
      '......##',
      '.....###',
      '##..###.',
      '######..',
      '.####...',
      '..##....',
      '........',
    ],
    no: [
      '##....##',
      '###..###',
      '.######.',
      '..####..',
      '..####..',
      '.######.',
      '###..###',
      '##....##',
    ],
    unknown: [
      '..####..',
      '.##..##.',
      '.....##.',
      '....##..',
      '...##...',
      '...##...',
      '........',
      '...##...',
    ],
  }

  /** One SVG path per bitmap: a unit square for every painted cell. */
  const PATHS = Object.fromEntries(
    Object.entries(BITMAPS).map(([answer, rows]) => [
      answer,
      rows
        .flatMap((row, y) => [...row].map((cell, x) => (cell === '#' ? `M${x} ${y}h1v1h-1z` : '')))
        .join(''),
    ]),
  ) as Record<Answer, string>

  export const LABELS: Record<Answer, string> = { yes: 'Yes', no: 'No', unknown: 'Not stated' }
</script>

<script lang="ts">
  /** `labelled` gives screen readers the answer; turn it off where the label is already visible. */
  let { answer, labelled = true }: { answer: Answer; labelled?: boolean } = $props()
</script>

<!-- Screen readers hear the label; the glyph is drawn for the eye alone. -->
<svg
  viewBox="0 0 8 8"
  shape-rendering="crispEdges"
  aria-hidden="true"
  class="size-[calc(8*var(--ui-px))] shrink-0 {answer === 'yes'
    ? 'text-yes'
    : answer === 'no'
      ? 'text-no'
      : 'text-muted'}"
>
  <path d={PATHS[answer]} fill="currentColor" />
</svg>
{#if labelled}<span class="sr-only">{LABELS[answer]}</span>{/if}
