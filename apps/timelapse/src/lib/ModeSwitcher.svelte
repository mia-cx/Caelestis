<script lang="ts" module>
  import type { Heat, HeatWindow, Layers } from './player.ts'

  /** The map's display modes: the timelapse as painted, or one of its heatmaps over it. */
  export const MODES: { heat: Heat | null; name: string; hint: string; image: string }[] = [
    { heat: null, name: 'Timelapse', hint: 'The canvas as painted', image: '/modes/timelapse.webp' },
    { heat: 'activity', name: 'Activity', hint: 'Where the canvas changes most', image: '/modes/activity.webp' },
    { heat: 'contested', name: 'Contested', hint: 'Pixels painted over again and again', image: '/modes/contested.webp' },
  ]

  const WINDOWS: { window: HeatWindow; name: string }[] = [
    { window: 'day', name: '24 h' },
    { window: 'week', name: '7 d' },
    { window: 'month', name: '30 d' },
    { window: 'all', name: 'All' },
  ]
</script>

<script lang="ts">
  type Props = {
    layers: Layers
    onChange: (layers: Layers) => void
  }

  let { layers, onChange }: Props = $props()

  /** How long the pointer may leave before the tiles fold away. */
  const LEAVE_MS = 300

  let hovered = $state(false)
  let pinned = $state(false)
  let focused = $state(false)
  const open = $derived(hovered || pinned || focused)
  const current = $derived(MODES.find((mode) => mode.heat === layers.heat) ?? MODES[0])

  let root: HTMLElement
  let trigger: HTMLButtonElement
  let leaving: ReturnType<typeof setTimeout> | undefined

  function enter() {
    clearTimeout(leaving)
    hovered = true
  }

  function leave() {
    leaving = setTimeout(() => (hovered = false), LEAVE_MS)
  }

  function close() {
    clearTimeout(leaving)
    hovered = pinned = focused = false
    trigger.focus()
  }

  /** Arrow keys move the choice through a radio group, wrapping, as native radios do. */
  function arrows<T>(event: KeyboardEvent, items: T[], index: number, pick: (item: T) => void) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = (index + step + items.length) % items.length
    pick(items[next])
    const group = (event.currentTarget as HTMLElement).parentElement
    ;(group?.children[next] as HTMLElement | undefined)?.focus()
  }

  function openWithKeys(event: KeyboardEvent) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowUp') return
    event.preventDefault()
    pinned = true
    // The checked tile takes the focus once the tiles are on screen.
    requestAnimationFrame(() => root.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus())
  }
</script>

<svelte:window
  onpointerdown={(event) => {
    if (pinned && !root.contains(event.target as Node)) pinned = false
  }}
/>

<!-- Hovering opens the tiles as a pointer convenience; the button and keys do the same. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="switcher"
  bind:this={root}
  onpointerenter={enter}
  onpointerleave={leave}
  onkeydown={(event) => event.key === 'Escape' && open && close()}
>
  <button
    class="tile current"
    bind:this={trigger}
    aria-expanded={open}
    aria-controls="map-modes"
    aria-label={`Map mode: ${current.name}`}
    title="Map mode (H)"
    onclick={() => (pinned = !pinned)}
    onkeydown={openWithKeys}
  >
    <img src={current.image} alt="" />
    <span>{current.name}</span>
  </button>

  {#if open}
    <div
      class="panel"
      id="map-modes"
      onfocusin={() => (focused = true)}
      onfocusout={(event) => (focused = root.contains(event.relatedTarget as Node | null) && event.relatedTarget !== trigger)}
    >
      <div class="modes" role="radiogroup" aria-label="Map mode">
        {#each MODES as mode, i (mode.name)}
          {@const checked = mode.heat === layers.heat}
          <button
            class="tile"
            role="radio"
            aria-checked={checked}
            tabindex={checked ? 0 : -1}
            title={`${mode.hint} (H)`}
            onclick={() => onChange({ ...layers, heat: mode.heat })}
            onkeydown={(event) => arrows(event, MODES, i, (next) => onChange({ ...layers, heat: next.heat }))}
          >
            <img src={mode.image} alt="" />
            <span>{mode.name}</span>
          </button>
        {/each}
      </div>

      {#if layers.heat}
        <div class="settings">
          <span class="label" id="heat-window">Window</span>
          <div class="segments" role="radiogroup" aria-labelledby="heat-window">
            {#each WINDOWS as option, i (option.window)}
              {@const checked = option.window === layers.window}
              <button
                role="radio"
                aria-checked={checked}
                tabindex={checked ? 0 : -1}
                title="Time the heatmap counts, up to the moment shown"
                onclick={() => onChange({ ...layers, window: option.window })}
                onkeydown={(event) => arrows(event, WINDOWS, i, (next) => onChange({ ...layers, window: next.window }))}
              >
                {option.name}
              </button>
            {/each}
          </div>
          <label class="label" for="heat-opacity">Opacity</label>
          <div class="opacity">
            <input
              id="heat-opacity"
              type="range"
              min="0"
              max="100"
              value={Math.round(layers.opacity * 100)}
              oninput={(event) => onChange({ ...layers, opacity: event.currentTarget.valueAsNumber / 100 })}
            />
            <output for="heat-opacity">{Math.round(layers.opacity * 100)}%</output>
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .switcher {
    position: fixed;
    /* Open, the panel covers the legend and credits rather than slipping under them. */
    z-index: 1;
    left: 12px;
    bottom: calc(var(--bar) + 12px);
    display: flex;
    align-items: flex-end;
    gap: 8px;
    font: 12px/1.3 system-ui, sans-serif;
    color: var(--text);
  }
  .tile {
    position: relative;
    display: block;
    box-sizing: border-box;
    width: 64px;
    height: 64px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    background: var(--surface);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .tile img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  /* The name over the bottom of the preview, on a shade so it reads over any colour. */
  .tile span {
    position: absolute;
    inset: auto 0 0;
    padding: 12px 4px 4px;
    background: linear-gradient(transparent, #000c);
    font-size: 11px;
    font-weight: 500;
    text-align: center;
  }
  .tile:hover {
    border-color: var(--muted);
  }
  .tile:focus-visible,
  .segments button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .panel {
    display: flex;
    align-items: stretch;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  .modes {
    display: flex;
    gap: 8px;
  }
  .modes [aria-checked='true'] {
    border: 2px solid var(--text);
  }
  .settings {
    display: grid;
    grid-template-columns: auto auto;
    align-content: center;
    align-items: center;
    gap: 8px 12px;
    margin-left: 12px;
    padding-left: 12px;
    border-left: 1px solid var(--border);
  }
  .label {
    color: var(--muted);
  }
  .segments {
    display: flex;
    padding: 2px;
    border-radius: 6px;
    background: var(--raised);
  }
  .segments button {
    min-width: 40px;
    height: 26px;
    padding: 0 8px;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--muted);
    font: inherit;
    cursor: pointer;
  }
  .segments button:hover {
    color: var(--text);
  }
  .segments [aria-checked='true'] {
    background: var(--selected);
    color: var(--text);
  }
  .opacity {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  input[type='range'] {
    width: 120px;
    margin: 0;
    accent-color: var(--text);
  }
  output {
    min-width: 4ch;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  /* On a phone the settings sit under the tiles rather than beside them. */
  @media (max-width: 560px) {
    .panel {
      flex-direction: column;
    }
    .settings {
      margin: 8px 0 0;
      padding: 8px 0 0;
      border-left: 0;
      border-top: 1px solid var(--border);
    }
  }
</style>
