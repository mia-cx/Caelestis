<script lang="ts">
  import { HEAT_WINDOWS, MAP_MODES, type MapModeInfo } from './data.js'

  let activeId = $state<MapModeInfo['id']>('activity')
  let theme = $state<'night' | 'day'>('night')
  let heatWindow = $state<(typeof HEAT_WINDOWS)[number]>('7 d')

  const active = $derived(MAP_MODES.find((item) => item.id === activeId) ?? MAP_MODES[0])

  function onModeKeydown(event: KeyboardEvent, index: number) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowDown' && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') {
      return
    }
    event.preventDefault()
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
    const next = MAP_MODES[(index + step + MAP_MODES.length) % MAP_MODES.length]
    activeId = next.id
  }
</script>

<div class="explorer">
  <div class="controls">
    <div class="mode-list" role="radiogroup" aria-label="Archive map modes">
      {#each MAP_MODES as mode, i (mode.id)}
        {@const checked = mode.id === activeId}
        <button
          type="button"
          role="radio"
          aria-checked={checked}
          tabindex={checked ? 0 : -1}
          class="mode-row"
          class:selected={checked}
          onclick={() => (activeId = mode.id)}
          onkeydown={(event) => onModeKeydown(event, i)}
        >
          <img
            src={mode.images[theme]}
            alt=""
            width="64"
            height="64"
            class="thumb"
          />
          <span class="mode-copy">
            <span class="mode-name">{mode.name}</span>
            <span class="mode-summary">{mode.summary}</span>
          </span>
        </button>
      {/each}
    </div>

    <div class="detail-copy">
      <p>{active.detail}</p>
    </div>
  </div>

  <div class="preview" class:day={theme === 'day'}>
    <div class="preview-header">
      <span class="preview-name">{active.name}</span>
      <div class="theme-switch" role="radiogroup" aria-label="Archive theme preview">
        <button
          type="button"
          role="radio"
          aria-checked={theme === 'night'}
          class:on={theme === 'night'}
          onclick={() => (theme = 'night')}
        >
          Night
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={theme === 'day'}
          class:on={theme === 'day'}
          onclick={() => (theme = 'day')}
        >
          Day
        </button>
      </div>
    </div>

    <div class="tile-stage">
      <img
        src={active.images[theme]}
        alt={`${active.name} mode preview in ${theme} theme`}
        width="256"
        height="256"
        class="tile-img"
      />
      <div class="legend-slot" aria-live="polite">
        {#if active.usesHeatmap}
          <div class="ramp-row">
            <span class="ramp-label">
              {active.id === 'activity' ? `Changes · ${heatWindow}` : `Overwrites · ${heatWindow}`}
            </span>
            <div class="ramp-bar" class:day-ramp={theme === 'day'} aria-hidden="true"></div>
            <div class="ramp-ends">
              <span>Quiet</span>
              <span>Busy</span>
            </div>
          </div>
          <div class="window-row" role="radiogroup" aria-label="Heatmap window">
            {#each HEAT_WINDOWS as win (win)}
              <button
                type="button"
                role="radio"
                aria-checked={heatWindow === win}
                class:picked={heatWindow === win}
                onclick={() => (heatWindow = win)}
              >
                {win}
              </button>
            {/each}
          </div>
        {:else}
          <p class="plain-legend">
            Street map (colour or greyscale), Wplace tile grid, and art opacity slider stay available in every mode.
          </p>
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .explorer {
    display: grid;
    grid-template-columns: 1fr;
    gap: 2rem;
    align-items: start;
  }

  @media (min-width: 56rem) {
    .explorer {
      grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
      gap: 3rem;
    }
  }

  .controls {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .mode-list {
    display: flex;
    flex-direction: column;
    border-top: var(--ui-px) solid var(--rule);
  }

  .mode-row {
    display: grid;
    grid-template-columns: 4rem minmax(0, 1fr);
    gap: 1rem;
    align-items: center;
    width: 100%;
    padding: 0.875rem 0.75rem;
    border: 0;
    border-bottom: var(--ui-px) solid var(--rule);
    background: transparent;
    color: var(--text);
    text-align: left;
    cursor: pointer;
    transition: background-color 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .mode-row:hover {
    background: color-mix(in oklab, var(--surface) 70%, transparent);
  }

  .mode-row.selected {
    background: var(--surface);
  }

  .thumb {
    width: 4rem;
    height: 4rem;
    object-fit: cover;
    image-rendering: pixelated;
    border: 2px solid var(--rule);
  }

  .mode-row.selected .thumb {
    border-color: #5fb3a8;
  }

  .mode-copy {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .mode-name {
    font-size: 1.25rem;
    line-height: 1.5rem;
    color: var(--text);
  }

  .mode-summary {
    color: var(--muted);
    font-size: 1rem;
    line-height: 1.375rem;
  }

  .detail-copy {
    min-height: 6rem;
    color: var(--text);
  }

  .preview {
    --p-bg: #141518;
    --p-surface: #1b1c20;
    --p-raised: #24262b;
    --p-border: #2c2e34;
    --p-text: #e4e4e7;
    --p-muted: #a5a7b0;
    --p-accent: #5fb3a8;

    position: relative;
    display: flex;
    flex-direction: column;
    background: var(--p-bg);
    color: var(--p-text);
    clip-path: var(--pixel-corners-lg);
    transition:
      background-color 250ms cubic-bezier(0.65, 0, 0.35, 1),
      color 250ms cubic-bezier(0.65, 0, 0.35, 1);
  }

  .preview::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--rule);
    clip-path: var(--pixel-card-ring);
  }

  .preview.day {
    --p-bg: #e6e7ea;
    --p-surface: #fbfbfc;
    --p-raised: #ecedf0;
    --p-border: #cfd2d9;
    --p-text: #1d1e22;
    --p-muted: #52555d;
    --p-accent: #2b8075;
  }

  .preview-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.75rem 1rem;
    background: var(--p-surface);
    border-bottom: 1px solid var(--p-border);
  }

  .preview-name {
    font-size: 1rem;
    line-height: 1.5rem;
  }

  .theme-switch {
    display: inline-flex;
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--p-raised);
  }

  .theme-switch button {
    min-height: 2rem;
    padding: 0 0.75rem;
    border: 1px solid transparent;
    background: transparent;
    color: var(--p-muted);
    font-size: 0.875rem;
    cursor: pointer;
  }

  .theme-switch button.on {
    background: var(--p-surface);
    border-color: var(--p-border);
    color: var(--p-text);
  }

  .tile-stage {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1rem;
    padding: 1.25rem;
    align-items: center;
  }

  @media (min-width: 30rem) {
    .tile-stage {
      grid-template-columns: 11rem minmax(0, 1fr);
      gap: 1.25rem;
    }
  }

  .tile-img {
    width: 100%;
    max-width: 11rem;
    aspect-ratio: 1;
    object-fit: cover;
    image-rendering: pixelated;
    border: 2px solid var(--p-border);
    justify-self: center;
  }

  .legend-slot {
    min-height: 8.5rem;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 0.875rem;
  }

  .ramp-row {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .ramp-label {
    font-size: 0.9375rem;
    line-height: 1.25rem;
    color: var(--p-text);
  }

  .ramp-bar {
    height: 0.75rem;
    background: linear-gradient(to right, #231151, #5f187f, #982d80, #d3436e, #f8765c, #febb81, #fcfdbf);
    border: 1px solid var(--p-border);
  }

  .ramp-bar.day-ramp {
    background: linear-gradient(to right, #fcfdbf, #febb81, #f8765c, #d3436e, #982d80, #5f187f, #231151);
  }

  .ramp-ends {
    display: flex;
    justify-content: space-between;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    color: var(--p-muted);
  }

  .window-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--p-raised);
    width: fit-content;
  }

  .window-row button {
    min-height: 2rem;
    padding: 0 0.625rem;
    border: 1px solid transparent;
    background: transparent;
    color: var(--p-muted);
    font-size: 0.875rem;
    cursor: pointer;
  }

  .window-row button.picked {
    background: var(--p-surface);
    border-color: var(--p-accent);
    color: var(--p-text);
  }

  .plain-legend {
    font-size: 0.9375rem;
    line-height: 1.45rem;
    color: var(--p-muted);
  }

  @media (prefers-reduced-motion: reduce) {
    .mode-row,
    .preview {
      transition: none;
    }
  }
</style>
