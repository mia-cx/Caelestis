import { type ProgressWindow, seconds } from '@caelestis/shared'

const unbounded: ProgressWindow = { start: null, end: null }

/** A shared tile can show any time covered by the outer bounds of its capturing templates. */
export const tileProgressWindow = (
  templates: readonly { readonly progressWindow?: ProgressWindow }[],
): ProgressWindow =>
  templates.reduce<ProgressWindow>(
    (tile, { progressWindow }) => ({
      start:
        tile.start === null || progressWindow?.start == null
          ? null
          : seconds(Math.min(tile.start, progressWindow.start)),
      end:
        tile.end === null || progressWindow?.end == null
          ? null
          : seconds(Math.max(tile.end, progressWindow.end)),
    }),
    templates[0]?.progressWindow ?? unbounded,
  )
