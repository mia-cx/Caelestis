<script lang="ts" module>
  /** Loading shorter than this shows nothing, so quick loads don't flash. */
  const SHOW_AFTER_MS = 200
  /** Once shown it stays at least this long, so it never blinks. */
  const SHOW_FOR_MS = 400
  /**
   * The ring's pixels clockwise from the top left, each a Wplace palette colour (the
   * manifest's `palette`), as `[column, row]` on the 3×3 grid.
   */
  const RING = [
    { at: [0, 0], colour: '#ed1c24' },
    { at: [1, 0], colour: '#ff7f27' },
    { at: [2, 0], colour: '#f6aa09' },
    { at: [2, 1], colour: '#0eb968' },
    { at: [2, 2], colour: '#10aea6' },
    { at: [1, 2], colour: '#4093e4' },
    { at: [0, 2], colour: '#6b50f6' },
    { at: [0, 1], colour: '#ec1f80' },
  ]
  /** A pixel's side and the gap between pixels, in grid units: one CSS pixel each at `scale` 1. */
  const CELL = 4
  const GAP = 1
  const SIDE = 3 * CELL + 2 * GAP
</script>

<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  type Props = {
    /** Whether something is loading; the throbber follows it after a short delay. */
    active: boolean
    /** What a screen reader announces while it shows. */
    label?: string
    /** Whole CSS pixels per grid unit, so the pixels stay crisp. */
    scale?: number
    /** On a small `surface-glass` chip, for laying over the map. */
    chip?: boolean
  }

  let { active, label = m.throbber_loading(), scale = 1, chip = false }: Props = $props()

  let shown = $state(false)
  let shownAt = 0

  // Shows after SHOW_AFTER_MS of loading and stays up at least SHOW_FOR_MS.
  $effect(() => {
    if (active === shown) return
    const wait = active ? SHOW_AFTER_MS : Math.max(0, SHOW_FOR_MS - (performance.now() - shownAt))
    const timer = setTimeout(() => {
      shown = active
      shownAt = performance.now()
    }, wait)
    return () => clearTimeout(timer)
  })
</script>

<!-- Always present, so screen readers hear the label when it appears. Never focusable. -->
<div class="throbber" class:chip={chip && shown} role="status" aria-label={label}>
  {#if shown}
    <svg
      viewBox={`0 0 ${SIDE} ${SIDE}`}
      width={SIDE * scale}
      height={SIDE * scale}
      shape-rendering="crispEdges"
      aria-hidden="true"
    >
      {#each RING as { at: [x, y], colour }, i (i)}
        <rect
          x={x * (CELL + GAP)}
          y={y * (CELL + GAP)}
          width={CELL}
          height={CELL}
          style:--colour={colour}
          style:--turn={i}
        />
      {/each}
    </svg>
    <span class="label">{label}</span>
  {/if}
</div>

<style>
  /* Pixels placed one by one around the ring, as on the canvas, each cleared three turns on:
     a short trail chasing clockwise. Placing is instant, no easing, like a placed pixel. */
  .throbber {
    --step: 110ms;
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .chip {
    padding: 6px;
    border: 1px solid var(--border);
    border-radius: min(6px, var(--radius));
    background: var(--surface-glass);
  }
  rect {
    fill: var(--border);
    animation: place calc(8 * var(--step)) step-end infinite;
    /* Negative, so every pixel starts in its place in the lap at once. */
    animation-delay: calc((var(--turn) - 8) * var(--step));
  }
  /* Three of eight turns placed. */
  @keyframes place {
    0% {
      fill: var(--colour);
    }
    37.5%,
    100% {
      fill: var(--border);
    }
  }
  /* A step every two-thirds of a second instead: a colour changing in place, nothing moving. */
  @media (prefers-reduced-motion: reduce) {
    .throbber {
      --step: 660ms;
    }
  }
  .label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
