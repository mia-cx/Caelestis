<script lang="ts" module>
  /** An overlay the Layers menu switches, in every map mode. */
  export type Overlay = { name: string; key: string; on: boolean; onToggle: () => void }
</script>

<script lang="ts">
  import type { Credit } from './player.ts'
  import Segments from './Segments.svelte'
  import type { ThemeChoice } from './theme.ts'

  type Props = {
    overlays: Overlay[]
    /** Whether the street map is drawn in greys rather than colour, and where a change goes. */
    greyscale: boolean
    onGreyscale: ((greyscale: boolean) => void) | undefined
    /** Whether the older daily snapshots play before the archive's own, who collected them,
     * and where a change goes. */
    archives: boolean
    archive: Credit
    onArchives: (shown: boolean) => void
    /** How opaque the timelapse's art is, 0 to 1, and where a new value goes. */
    art: number
    onArt: (art: number) => void
    /** The look picked, and where a new pick goes. */
    theme: ThemeChoice
    onTheme: (theme: ThemeChoice) => void
  }

  let { overlays, greyscale, onGreyscale, archives, archive, onArchives, art, onArt, theme, onTheme }: Props =
    $props()
  const percent = $derived(Math.round(art * 100))

  // Without a street map (onGreyscale unset) the titles don't mention one.
  const THEMES: { value: ThemeChoice; name: string; title: string }[] = $derived([
    { value: 'day', name: 'Day', title: onGreyscale ? 'Light, with a light street map' : 'Light' },
    { value: 'night', name: 'Night', title: onGreyscale ? 'Dark, with a dark street map' : 'Dark' },
    { value: 'auto', name: 'Auto', title: "Follow this device's light or dark setting" },
  ])

  let open = $state(false)
  let root: HTMLElement
  let button: HTMLButtonElement

  function close() {
    open = false
    button.focus()
  }
</script>

<svelte:window
  onpointerdown={(event) => {
    if (open && !root.contains(event.target as Node)) open = false
  }}
/>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="layers" bind:this={root} onkeydown={(event) => event.key === 'Escape' && open && close()}>
  <button
    class="toggle"
    bind:this={button}
    aria-label="Layers"
    title="Layers"
    aria-expanded={open}
    aria-controls="layers-panel"
    onclick={() => (open = !open)}
  >
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      <path d="M10 3 17.5 7 10 11 2.5 7Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
      <path d="M3.5 10.5 10 14l6.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M3.5 13.5 10 17l6.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
  {#if open}
    <div class="panel" id="layers-panel">
      {#each overlays as overlay (overlay.name)}
        <label class="row" title={`${overlay.on ? 'Hide' : 'Show'} the ${overlay.name.toLowerCase()} (${overlay.key})`}>
          <span class="name">{overlay.name}</span>
          <kbd>{overlay.key}</kbd>
          <input type="checkbox" role="switch" checked={overlay.on} onchange={overlay.onToggle} />
        </label>
      {/each}
      {#if onGreyscale}
        <label class="row" title="Draw the street map in greys, so only the art has colour">
          <span class="name">Greyscale map</span>
          <input
            type="checkbox"
            role="switch"
            checked={greyscale}
            onchange={(event) => onGreyscale?.(event.currentTarget.checked)}
          />
        </label>
      {/if}
      <div class="archives">
        <label class="row" title="Play daily snapshots from before this archive began, Aug 2025 to Nov 2026">
          <span class="name">Historic daily snapshots from Eralyon</span>
          <input type="checkbox" role="switch" checked={archives} onchange={(event) => onArchives(event.currentTarget.checked)} />
        </label>
        <p class="source">
          <a href={archive.url} target="_blank" rel="noreferrer">{archive.name}</a>
          by <a href={archive.maintainerUrl} target="_blank" rel="noreferrer">{archive.maintainer}</a>
        </p>
      </div>
      <div class="art" title={onGreyscale ? 'Fade the pixel art to see the map under it' : 'Fade the pixel art'}>
        <label class="name" for="layers-art">Art opacity</label>
        <input
          id="layers-art"
          type="range"
          min="0"
          max="100"
          value={percent}
          oninput={(event) => onArt(event.currentTarget.valueAsNumber / 100)}
        />
        <output for="layers-art">{percent}%</output>
      </div>
      <div class="theme">
        <span class="name" id="layers-theme">Theme</span>
        <Segments options={THEMES} value={theme} labelledby="layers-theme" onChange={onTheme} />
      </div>
    </div>
  {/if}
</div>

<style>
  .layers {
    position: relative;
    font: 14px/1.4 system-ui, sans-serif;
    color: var(--text);
  }
  .toggle {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
    color: inherit;
    cursor: pointer;
  }
  .toggle:hover,
  .toggle[aria-expanded='true'] {
    background: var(--hover);
  }
  .toggle:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* Anchored beneath the button, over the map rather than in the page's flow. */
  .panel {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    min-width: 200px;
    padding: 4px 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  .row,
  .art {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
  }
  /* A switch's whole row toggles it; the slider's row is only its label. */
  .row {
    cursor: pointer;
  }
  .row:hover {
    background: var(--hover);
  }
  .name {
    flex: 1;
    white-space: nowrap;
  }
  /* Who collected the daily snapshots, under their switch, credited whether or not they play. */
  .source {
    margin: -6px 0 0;
    padding: 0 12px 8px;
    color: var(--muted);
    font-size: 12px;
  }
  /* A name never breaks, not even at Hugi-R's hyphen. */
  .source a {
    color: inherit;
    white-space: nowrap;
  }
  .source a:hover {
    color: var(--text);
  }
  input[type='range'] {
    width: 96px;
    margin: 0;
    accent-color: var(--text);
  }
  output {
    min-width: 4ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* Apart from the overlays, beneath a divider: it changes how everything looks. */
  .theme {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 4px;
    padding: 8px 12px 4px;
    border-top: 1px solid var(--border);
  }
  kbd {
    min-width: 1.5em;
    padding: 0 4px;
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--muted);
    font: 11px/18px ui-monospace, monospace;
    text-align: center;
  }
  /* A switch: a track with a knob that slides right when on. */
  input[role='switch'] {
    appearance: none;
    position: relative;
    width: 32px;
    height: 18px;
    margin: 0;
    border-radius: 9px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--border);
    cursor: pointer;
    transition: background 120ms ease-out;
  }
  input[role='switch']::before {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--muted);
    transition: transform 120ms ease-out;
  }
  input[role='switch']:checked {
    background: var(--accent);
    box-shadow: none;
  }
  input[role='switch']:checked::before {
    background: var(--background);
    transform: translateX(14px);
  }
  @media (prefers-reduced-motion: reduce) {
    input[role='switch'],
    input[role='switch']::before {
      transition: none;
    }
  }
</style>
