<script lang="ts" module>
  import * as m from '@caelestis/i18n/messages'
  import type { Heat, HeatWindow, Layers } from './player.ts'
  import type { Theme } from './theme.ts'

  /** The map's display modes: the timelapse as painted, or one of its heatmaps over it, with
   * a preview of each in either theme. The timelapse's is all paint, so it serves both. Names
   * and hints are getters, so they read the page's current language. */
  export const MODES: { heat: Heat | null; name: string; hint: string; images: Record<Theme, string> }[] = [
    {
      heat: null,
      get name() {
        return m.mode_timelapse()
      },
      get hint() {
        return m.mode_timelapse_hint()
      },
      images: { day: '/modes/timelapse.webp', night: '/modes/timelapse.webp' },
    },
    {
      heat: 'activity',
      get name() {
        return m.mode_activity()
      },
      get hint() {
        return m.mode_activity_hint()
      },
      images: { day: '/modes/activity-day.webp', night: '/modes/activity.webp' },
    },
    {
      heat: 'contested',
      get name() {
        return m.mode_contested()
      },
      get hint() {
        return m.mode_contested_hint()
      },
      images: { day: '/modes/contested-day.webp', night: '/modes/contested.webp' },
    },
  ]

  const heatWindow = (value: HeatWindow, name: () => string) => ({
    value,
    get name() {
      return name()
    },
    get title() {
      return m.mode_window_hint()
    },
  })
  const WINDOWS: { value: HeatWindow; name: string; title: string }[] = [
    heatWindow('day', () => m.mode_window_hours({ hours: 24 })),
    heatWindow('week', () => m.mode_window_days({ days: 7 })),
    heatWindow('month', () => m.mode_window_days({ days: 30 })),
    heatWindow('all', m.mode_window_all),
  ]
</script>

<script lang="ts">
  import Segments, { arrows } from './Segments.svelte'
  import Switch from './Switch.svelte'

  type Props = {
    layers: Layers
    /** Which look the previews show. */
    theme: Theme
    /** Whether the controls are in Wplace's pixel style, which draws the slider as Wplace's. */
    pixel: boolean
    onChange: (layers: Layers) => void
    /** Whether alliance headquarters are marked, in every mode, and where a change goes; undefined
     * while none are published. */
    headquarters: boolean | undefined
    onHeadquarters: (shown: boolean) => void
  }

  let { layers, theme, pixel, onChange, headquarters, onHeadquarters }: Props = $props()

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
    aria-label={m.mode_label({ mode: current.name })}
    title={m.mode_title()}
    onclick={() => (pinned = !pinned)}
    onkeydown={openWithKeys}
  >
    <img src={current.images[theme]} alt="" />
    <span>{current.name}</span>
  </button>

  {#if open}
    <div
      class="panel caelestis-surface"
      class:pins={headquarters !== undefined}
      id="map-modes"
      onfocusin={() => (focused = true)}
      onfocusout={(event) => (focused = root.contains(event.relatedTarget as Node | null) && event.relatedTarget !== trigger)}
    >
      <div class="modes" role="radiogroup" aria-label={m.mode_group()}>
        {#each MODES as mode, i (mode.heat)}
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
            <img src={mode.images[theme]} alt="" />
            <span>{mode.name}</span>
          </button>
        {/each}
      </div>

      <!-- Before a heatmap's settings, so it stays where it is as they come and go. -->
      {#if headquarters !== undefined}
        <label class="headquarters" title={m.layers_headquarters_title()}>
          <span>{m.layers_headquarters()}</span>
          <Switch checked={headquarters} onchange={(event) => onHeadquarters(event.currentTarget.checked)} />
        </label>
      {/if}

      {#if layers.heat}
        <div class="settings">
          <span class="label" id="heat-window">{m.mode_window()}</span>
          <Segments
            options={WINDOWS}
            value={layers.window}
            labelledby="heat-window"
            onChange={(window) => onChange({ ...layers, window })}
          />
          <label class="label" for="heat-opacity">{m.mode_opacity()}</label>
          <div class="opacity">
            <input
              id="heat-opacity"
              class={{ 'caelestis-slider': pixel }}
              type="range"
              min="0"
              max="100"
              value={Math.round(layers.opacity * 100)}
              style:--fill={`${Math.round(layers.opacity * 100)}%`}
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
    /* Beside the 40px button back to Wplace. */
    left: calc(12px + 40px + 8px);
    --offset: calc(var(--bar) + 12px);
    bottom: var(--offset);
    display: flex;
    align-items: flex-end;
    gap: 8px;
    font: var(--size-small) / 1.3 var(--font);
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
  /* The name over the bottom of the preview, on a shade of the surface so it reads over any
     colour in either theme. */
  .tile span {
    position: absolute;
    inset: auto 0 0;
    padding: 12px 4px 4px;
    background: linear-gradient(transparent, color-mix(in srgb, var(--surface) 85%, transparent));
    font-size: var(--size-tiny);
    font-weight: 500;
    text-align: center;
  }
  .tile:hover {
    border-color: var(--muted);
  }
  .tile:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .panel {
    display: flex;
    align-items: stretch;
    box-sizing: border-box;
    max-height: calc(100dvh - var(--offset) - 12px);
    overflow-y: auto;
    padding: 8px;
  }
  .modes {
    display: flex;
    gap: 8px;
  }
  .modes [aria-checked='true'] {
    border: 2px solid var(--text);
  }
  /* Pixel frames each preview in ink, the picked one in Wplace's blue, and the panel in ink
     (caelestis-surface). */
  :global([data-caelestis-style='pixel']) .tile {
    border: 2px solid var(--caelestis-pixel-ink);
  }
  :global([data-caelestis-style='pixel']) .modes [aria-checked='true'] {
    border: 3px solid var(--caelestis-primary);
  }
  :global([data-caelestis-style='classic']) .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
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
  .headquarters {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-left: 12px;
    padding-left: 12px;
    border-left: 1px solid var(--border);
    white-space: nowrap;
    cursor: pointer;
  }
  .label {
    color: var(--muted);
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
  @media (max-width: 640px) {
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
  /* With the headquarters switch the row is wider, so it stacks sooner. */
  @media (max-width: 800px) {
    .pins {
      flex-direction: column;
    }
    .pins :is(.headquarters, .settings) {
      margin: 8px 0 0;
      padding: 8px 0 0;
      border-left: 0;
      border-top: 1px solid var(--border);
    }
  }
  @media (max-width: 800px) and (pointer: coarse) {
    .headquarters {
      min-height: 36px;
    }
  }
  /* When the panel can't fit beside the tile, open above the row. */
  @media (max-width: 420px) {
    .panel {
      position: absolute;
      left: calc(-40px - 8px);
      bottom: calc(100% + 8px);
      max-height: calc(100dvh - var(--offset) - 64px - 8px - 12px);
    }
  }
</style>
