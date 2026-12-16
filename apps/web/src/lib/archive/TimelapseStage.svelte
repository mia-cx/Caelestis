<script lang="ts">
  import { onMount } from 'svelte'
  import { buildArchiveUrl, ERALYON_CREDIT, KYOTO_FRAMES, KYOTO_SPOT } from './data.js'

  type StageMode = 'timelapse' | 'compare'

  const INTERVAL_MS = 1250
  const TOTAL = KYOTO_FRAMES.length

  let stageEl = $state<HTMLElement>()
  let mode = $state<StageMode>('timelapse')
  let frameIndex = $state(TOTAL - 1)
  let playing = $state(false)
  let reverse = $state(false)
  let showGrid = $state(false)
  let split = $state(50)
  let userPaused = $state(false)
  let onScreen = $state(true)
  let reducedMotion = $state(false)

  const current = $derived(KYOTO_FRAMES[frameIndex] ?? KYOTO_FRAMES[TOTAL - 1])
  const openUrl = $derived(
    mode === 'compare'
      ? buildArchiveUrl(KYOTO_SPOT, { t: KYOTO_FRAMES[0].timestamp, span: '30d' })
      : buildArchiveUrl(KYOTO_SPOT, { t: current.timestamp }),
  )
  const openLabel = $derived(
    mode === 'compare' ? 'Open Kyoto span in the archive' : `Open Kyoto at ${current.tickLabel}`,
  )

  onMount(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    reducedMotion = mq.matches
    if (!reducedMotion) {
      frameIndex = 0
      playing = true
    }

    const onMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches
      if (reducedMotion) playing = false
    }
    mq.addEventListener('change', onMotionChange)

    const observer = new IntersectionObserver(
      ([entry]) => {
        onScreen = Boolean(entry?.isIntersecting)
      },
      { threshold: 0.2 },
    )
    if (stageEl) observer.observe(stageEl)

    return () => {
      mq.removeEventListener('change', onMotionChange)
      observer.disconnect()
    }
  })

  $effect(() => {
    if (mode !== 'timelapse' || !playing || !onScreen || reducedMotion) return
    const id = setInterval(() => {
      frameIndex = reverse ? (frameIndex - 1 + TOTAL) % TOTAL : (frameIndex + 1) % TOTAL
    }, INTERVAL_MS)
    return () => clearInterval(id)
  })

  function togglePlay() {
    if (mode !== 'timelapse') mode = 'timelapse'
    playing = !playing
    userPaused = !playing
  }

  function toggleReverse() {
    reverse = !reverse
    if (mode === 'timelapse' && !playing && !userPaused && !reducedMotion) {
      playing = true
    }
  }

  function step(delta: number) {
    mode = 'timelapse'
    playing = false
    userPaused = true
    frameIndex = Math.max(0, Math.min(TOTAL - 1, frameIndex + delta))
  }

  function selectMode(next: StageMode) {
    mode = next
    if (next === 'compare') {
      playing = false
    } else if (!userPaused && !reducedMotion) {
      playing = true
    }
  }

  function onStageKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null
    if (target?.closest('input, button, a')) return
    if (event.key === ' ') {
      event.preventDefault()
      togglePlay()
    } else if (event.key === 'ArrowRight' && mode === 'timelapse') {
      event.preventDefault()
      step(1)
    } else if (event.key === 'ArrowLeft' && mode === 'timelapse') {
      event.preventDefault()
      step(-1)
    } else if (event.key.toLowerCase() === 'g') {
      event.preventDefault()
      showGrid = !showGrid
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  bind:this={stageEl}
  class="stage"
  role="region"
  aria-label="Interactive Kyoto Wplace timelapse preview"
  tabindex="0"
  onkeydown={onStageKeydown}
>
  <div class="stage-top">
    <div class="segmented" role="radiogroup" aria-label="Preview mode">
      <button
        type="button"
        role="radio"
        aria-checked={mode === 'timelapse'}
        class:active={mode === 'timelapse'}
        onclick={() => selectMode('timelapse')}
      >
        Timelapse
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={mode === 'compare'}
        class:active={mode === 'compare'}
        onclick={() => selectMode('compare')}
      >
        Before / After
      </button>
    </div>

    <div class="stage-tools">
      <button
        type="button"
        class="tool-btn"
        aria-pressed={showGrid}
        title="Toggle Wplace tile grid (G)"
        onclick={() => (showGrid = !showGrid)}
      >
        Tile grid
      </button>
    </div>
  </div>

  <div class="viewport">
    {#if mode === 'timelapse'}
      {#each KYOTO_FRAMES as frame, i (frame.id)}
        <img
          src={frame.src}
          alt={i === frameIndex ? frame.alt : ''}
          aria-hidden={i !== frameIndex}
          width="960"
          height="504"
          loading={i === 0 || i === TOTAL - 1 ? 'eager' : 'lazy'}
          decoding="async"
          class="frame"
          class:visible={i === frameIndex}
        />
      {/each}
    {:else}
      <img
        src={KYOTO_FRAMES[TOTAL - 1].src}
        alt="Kyoto Wplace canvas on 16 December 2026"
        width="960"
        height="504"
        class="frame visible"
      />
      <img
        src={KYOTO_FRAMES[0].src}
        alt="Kyoto Wplace canvas on 10 August 2025"
        width="960"
        height="504"
        class="frame visible before-layer"
        style:clip-path={`inset(0 ${100 - split}% 0 0)`}
      />
      <div class="split-line" style:left={`${split}%`} aria-hidden="true">
        <span class="split-handle"></span>
      </div>
      <span class="corner-stamp left" aria-hidden="true">Aug 2025</span>
      <span class="corner-stamp right" aria-hidden="true">Dec 2026</span>
      <input
        type="range"
        class="split-input"
        min="6"
        max="94"
        step="1"
        aria-label="Compare August 2025 and December 2026"
        aria-valuetext={`${split}% August 2025, ${100 - split}% December 2026`}
        bind:value={split}
      />
    {/if}

    {#if showGrid}
      <div class="tile-grid" aria-hidden="true"></div>
    {/if}
  </div>

  <div class="player-bar">
    {#if mode === 'timelapse'}
      <div class="transport">
        <button
          type="button"
          class="icon-btn"
          class:reverse-on={reverse}
          aria-label="Reverse playback"
          aria-pressed={reverse}
          title={reverse ? 'Playing backward' : 'Reverse direction'}
          onclick={toggleReverse}
        >
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <path
              d="M14 7H6l3-3M6 13h8l-3 3"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="square"
            />
          </svg>
        </button>

        <button
          type="button"
          class="play-btn"
          aria-label={playing ? 'Pause timelapse' : 'Play timelapse'}
          onclick={togglePlay}
        >
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            {#if playing}
              <rect x="5" y="4" width="3.5" height="12" fill="currentColor" />
              <rect x="11.5" y="4" width="3.5" height="12" fill="currentColor" />
            {:else if reverse}
              <path d="M14 4v12L5 10Z" fill="currentColor" />
            {:else}
              <path d="M6 4v12l9-6Z" fill="currentColor" />
            {/if}
          </svg>
        </button>
      </div>

      <div class="scrubber-wrap">
        <div class="ticks" aria-hidden="true">
          {#each KYOTO_FRAMES as frame, i (frame.id)}
            <span class:current-tick={i === frameIndex} class:live-tick={frame.source === 'live'}>
              {frame.tickLabel}
            </span>
          {/each}
        </div>
        <div class="track-shell">
          <div class="track-segments" aria-hidden="true">
            <span class="seg-history"></span>
            <span class="seg-live"></span>
          </div>
          <input
            type="range"
            class="scrubber"
            min="0"
            max={TOTAL - 1}
            step="1"
            aria-label="Kyoto archive timestamp"
            aria-valuetext={current.utcLabel}
            value={frameIndex}
            oninput={(event) => {
              playing = false
              userPaused = true
              frameIndex = event.currentTarget.valueAsNumber
            }}
          />
        </div>
      </div>

      <output class="clock" aria-live="off">{current.utcLabel}</output>
    {:else}
      <div class="compare-bar">
        <span class="compare-label">Drag the divider or use arrow keys to wipe between snapshots.</span>
        <output class="clock" aria-live="off">Aug 2025 ↔ Dec 2026</output>
      </div>
    {/if}
  </div>

  <div class="stage-meta">
    <p class="credit-slot">
      {#if mode === 'timelapse' && current.source === 'live'}
        Kyoto · 35.0116° N, 135.7681° E · Live archive
      {:else}
        Kyoto · Historic snapshots from
        <a href={ERALYON_CREDIT.url} target="_blank" rel="noreferrer">{ERALYON_CREDIT.name}</a>
        by
        <a href={ERALYON_CREDIT.maintainerUrl} target="_blank" rel="noreferrer"
          >{ERALYON_CREDIT.maintainer}</a
        >
      {/if}
    </p>
    <a class="open-spot" href={openUrl} target="_blank" rel="noopener">
      {openLabel}
    </a>
  </div>
</div>

<style>
  .stage {
    --stage-bg: #141518;
    --stage-surface: #1b1c20;
    --stage-raised: #24262b;
    --stage-border: #2c2e34;
    --stage-teal: #5fb3a8;
    --stage-violet: #a896e0;
    --stage-text: #e4e4e7;
    --stage-muted: #a5a7b0;

    position: relative;
    display: flex;
    flex-direction: column;
    background: var(--stage-surface);
    clip-path: var(--pixel-corners-lg);
  }

  .stage::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--rule);
    clip-path: var(--pixel-card-ring);
    z-index: 2;
  }

  .stage:focus-visible {
    outline: var(--ui-px) solid var(--stage-teal);
    outline-offset: calc(-1 * var(--ui-px));
  }

  .stage-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--stage-border);
    background: var(--stage-bg);
  }

  .segmented {
    display: inline-flex;
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--stage-raised);
  }

  .segmented button,
  .tool-btn {
    min-height: 2.25rem;
    padding: 0 0.75rem;
    border: 1px solid transparent;
    background: transparent;
    color: var(--stage-muted);
    font-size: 0.9375rem;
    line-height: 1.25rem;
    cursor: pointer;
    transition:
      background-color 150ms cubic-bezier(0.22, 1, 0.36, 1),
      color 150ms cubic-bezier(0.22, 1, 0.36, 1),
      border-color 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .segmented button.active {
    background: var(--stage-surface);
    border-color: var(--stage-border);
    color: var(--stage-text);
  }

  .tool-btn {
    border-color: var(--stage-border);
    background: var(--stage-raised);
    color: var(--stage-text);
  }

  .tool-btn[aria-pressed='true'] {
    border-color: var(--stage-teal);
    color: var(--stage-teal);
  }

  .segmented button:hover,
  .tool-btn:hover {
    color: var(--stage-text);
  }

  .viewport {
    position: relative;
    width: 100%;
    aspect-ratio: 960 / 504;
    overflow: hidden;
    background: var(--stage-bg);
    user-select: none;
  }

  .frame {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    image-rendering: pixelated;
    opacity: 0;
    pointer-events: none;
  }

  .frame.visible {
    opacity: 1;
  }

  .tile-grid {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background-image:
      linear-gradient(to right, rgb(95 179 168 / 0.42) 1px, transparent 1px),
      linear-gradient(to bottom, rgb(95 179 168 / 0.42) 1px, transparent 1px);
    background-size: 16.666% 25%;
  }

  .split-line {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 3px;
    transform: translateX(-50%);
    background: var(--stage-teal);
    pointer-events: none;
  }

  .split-handle {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 1.75rem;
    height: 2.5rem;
    transform: translate(-50%, -50%);
    background: var(--stage-bg);
    border: 2px solid var(--stage-teal);
  }

  .split-handle::before,
  .split-handle::after {
    content: '';
    position: absolute;
    top: 50%;
    width: 0;
    height: 0;
    border-top: 5px solid transparent;
    border-bottom: 5px solid transparent;
    transform: translateY(-50%);
  }

  .split-handle::before {
    left: 4px;
    border-right: 5px solid var(--stage-teal);
  }

  .split-handle::after {
    right: 4px;
    border-left: 5px solid var(--stage-teal);
  }

  .corner-stamp {
    position: absolute;
    top: 0.75rem;
    padding: 0.25rem 0.5rem;
    background: rgb(20 21 24 / 0.86);
    border: 1px solid var(--stage-border);
    color: var(--stage-text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    line-height: 1rem;
    pointer-events: none;
  }

  .corner-stamp.left {
    left: 0.75rem;
    border-color: var(--stage-violet);
  }

  .corner-stamp.right {
    right: 0.75rem;
    border-color: var(--stage-teal);
  }

  .split-input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: ew-resize;
  }

  .player-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1rem;
    min-height: 5.5rem;
    padding: 0.75rem 1rem;
    border-top: 1px solid var(--stage-border);
    background: var(--stage-surface);
  }

  .transport {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex: none;
  }

  .icon-btn,
  .play-btn {
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    padding: 0;
    border: 1px solid var(--stage-border);
    cursor: pointer;
    transition:
      background-color 150ms cubic-bezier(0.22, 1, 0.36, 1),
      color 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .icon-btn {
    background: var(--stage-raised);
    color: var(--stage-muted);
  }

  .icon-btn:hover {
    color: var(--stage-text);
  }

  .icon-btn.reverse-on {
    border-color: var(--stage-teal);
    color: var(--stage-teal);
  }

  .play-btn {
    background: var(--stage-text);
    border-color: var(--stage-text);
    color: var(--stage-bg);
  }

  .play-btn:hover {
    background: #ffffff;
  }

  .scrubber-wrap {
    flex: 1 1 15rem;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .ticks {
    display: flex;
    justify-content: space-between;
    gap: 0.25rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.6875rem;
    line-height: 1rem;
    color: var(--stage-muted);
  }

  .ticks span {
    white-space: nowrap;
  }

  .ticks .current-tick {
    color: var(--stage-violet);
  }

  .ticks .current-tick.live-tick {
    color: var(--stage-teal);
  }

  .track-shell {
    position: relative;
    height: 1.5rem;
    display: flex;
    align-items: center;
  }

  .track-segments {
    position: absolute;
    inset-inline: 0;
    height: 0.5rem;
    display: grid;
    grid-template-columns: 5fr 1fr;
    gap: 2px;
    pointer-events: none;
  }

  .seg-history {
    background: linear-gradient(to top, rgb(168 150 224 / 0.25), var(--stage-violet));
  }

  .seg-live {
    background: linear-gradient(to top, rgb(95 179 168 / 0.3), var(--stage-teal));
  }

  .scrubber {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 1.5rem;
    margin: 0;
    background: transparent;
    appearance: none;
    cursor: pointer;
  }

  .scrubber::-webkit-slider-thumb {
    appearance: none;
    width: 14px;
    height: 22px;
    background: #f2f2f2;
    border: 2px solid var(--stage-bg);
  }

  .scrubber::-moz-range-thumb {
    width: 14px;
    height: 22px;
    border-radius: 0;
    background: #f2f2f2;
    border: 2px solid var(--stage-bg);
  }

  .clock {
    flex: none;
    min-width: 19ch;
    text-align: right;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.8125rem;
    line-height: 1.25rem;
    font-variant-numeric: tabular-nums;
    color: var(--stage-text);
  }

  .compare-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    width: 100%;
  }

  .compare-label {
    color: var(--stage-muted);
    font-size: 0.9375rem;
    line-height: 1.35rem;
  }

  .stage-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    min-height: 3.125rem;
    padding: 0.625rem 1rem;
    border-top: 1px solid var(--stage-border);
    background: var(--stage-bg);
    font-size: 0.875rem;
    line-height: 1.35rem;
  }

  .credit-slot {
    min-height: 1.35rem;
    color: var(--stage-muted);
  }

  .credit-slot a {
    color: var(--stage-text);
  }

  .open-spot {
    color: var(--stage-teal);
    white-space: nowrap;
  }

  @media (max-width: 40rem) {
    .ticks span:nth-child(2),
    .ticks span:nth-child(4) {
      display: none;
    }

    .clock {
      min-width: auto;
      text-align: left;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .segmented button,
    .tool-btn,
    .icon-btn,
    .play-btn {
      transition: none;
    }
  }
</style>
