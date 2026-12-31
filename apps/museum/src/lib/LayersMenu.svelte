<script lang="ts" module>
  /** An overlay the Layers menu switches, in every map mode. */
  export type Overlay = {
    name: string
    key: string
    on: boolean
    onToggle: () => void
    /** Its whole tooltip in each state, so translations keep the name's own case and grammar. */
    show: string
    hide: string
  }
</script>

<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onMount } from 'svelte'
  import MuseumLinks from './MuseumLinks.svelte'
  import { canNotify, currentSubscription, store, subscribe, unsubscribe } from './notifications.ts'
  import type { Credit } from './player.ts'
  import Segments from './Segments.svelte'
  import Switch from './Switch.svelte'
  import type { ThemeChoice, UiStyle } from './theme.ts'

  type Props = {
    overlays: Overlay[]
    regions: boolean
    onRegions: (shown: boolean) => void
    regionOpacity: number
    onRegionOpacity: (opacity: number) => void
    /** Whether the areas of Wplace events are marked while they ran, and where a change goes. */
    events: boolean
    onEvents: (shown: boolean) => void
    /** Whether pixels flash as playback changes them, and where a change goes. */
    flash: boolean
    onFlash: (flash: boolean) => void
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
    /** How the controls are drawn, and where a new pick goes. */
    uiStyle: UiStyle
    onStyle: (style: UiStyle) => void
  }

  let {
    overlays,
    regions,
    onRegions,
    regionOpacity,
    onRegionOpacity,
    events,
    onEvents,
    flash,
    onFlash,
    greyscale,
    onGreyscale,
    archives,
    archive,
    onArchives,
    art,
    onArt,
    theme,
    onTheme,
    uiStyle,
    onStyle,
  }: Props = $props()

  // Without a street map (onGreyscale unset) the titles don't mention one.
  const THEMES: { value: ThemeChoice; name: string; title: string }[] = $derived([
    { value: 'day', name: m.layers_day(), title: onGreyscale ? m.layers_light_street() : m.layers_light() },
    { value: 'night', name: m.layers_night(), title: onGreyscale ? m.layers_dark_street() : m.layers_dark() },
    { value: 'auto', name: m.layers_auto(), title: m.layers_auto_title() },
  ])
  const STYLES: { value: UiStyle; name: string; title: string }[] = $derived([
    { value: 'pixel', name: m.layers_pixel(), title: m.layers_pixel_title() },
    { value: 'classic', name: m.layers_classic(), title: m.layers_classic_title() },
  ])

  let open = $state(false)
  let root: HTMLElement
  let button: HTMLButtonElement

  function close() {
    open = false
    button.focus()
  }

  // Wplace event notifications, offered where this browser can take them.
  const notifiable = canNotify()
  let notifying = $state(false)
  let notifyBusy = $state(false)
  let notifyBlocked = $state(notifiable && Notification.permission === 'denied')

  // Each visit stores this browser's subscription again, so one the Worker missed or that the
  // browser renewed unseen still gets notified.
  onMount(async () => {
    if (!notifiable) return
    const subscription = await currentSubscription()
    notifying = subscription !== null
    if (subscription) await store(subscription).catch((error) => console.error('Event notifications:', error))
  })

  /** Follows the switch, which has already flipped `notifying`, and settles on what worked. */
  async function toggleNotifications() {
    notifyBusy = true
    try {
      if (notifying) notifying = await subscribe()
      else await unsubscribe()
    } catch (error) {
      console.error('Event notifications:', error)
      notifying = (await currentSubscription()) !== null
    } finally {
      notifyBlocked = Notification.permission === 'denied'
      notifyBusy = false
    }
  }
</script>

{#snippet opacity(id: string, label: string, value: number, change: (value: number) => void)}
  {@const percent = Math.round(value * 100)}
  <div class="opacity">
    <label class="name" for={id}>{label}</label>
    <input
      {id}
      class={{ 'caelestis-slider': uiStyle === 'pixel' }}
      type="range"
      min="0"
      max="100"
      value={percent}
      style:--fill={`${percent}%`}
      oninput={(event) => change(event.currentTarget.valueAsNumber / 100)}
    />
    <output for={id}>{percent}%</output>
  </div>
{/snippet}

<svelte:window
  onpointerdown={(event) => {
    if (open && !root.contains(event.target as Node)) open = false
  }}
/>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="layers" bind:this={root} onkeydown={(event) => event.key === 'Escape' && open && close()}>
  <button
    class="toggle caelestis-bevel"
    bind:this={button}
    aria-label={m.archive_layers()}
    title={m.archive_layers()}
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
    <div class="panel caelestis-surface" id="layers-panel">
      {#each overlays as overlay (overlay.key)}
        <label class="row" title={overlay.on ? overlay.hide : overlay.show}>
          <span class="name">{overlay.name}</span>
          <kbd>{overlay.key}</kbd>
          <Switch checked={overlay.on} onchange={overlay.onToggle} />
        </label>
      {/each}
      <label class="row" title={m.layers_regions_title()}>
        <span class="name">{m.layers_regions()}</span>
        <Switch checked={regions} onchange={(event) => onRegions(event.currentTarget.checked)} />
      </label>
      {#if regions}
        {@render opacity('layers-regions', m.layers_region_opacity(), regionOpacity, onRegionOpacity)}
      {/if}
      <label class="row" title={m.layers_events_title()}>
        <span class="name">{m.layers_events()}</span>
        <Switch checked={events} onchange={(event) => onEvents(event.currentTarget.checked)} />
      </label>
      <label class="row" title={m.layers_flash_title()}>
        <span class="name">{m.export_flash()}</span>
        <Switch checked={flash} onchange={(event) => onFlash(event.currentTarget.checked)} />
      </label>
      {#if onGreyscale}
        <label class="row" title={m.layers_greyscale_title()}>
          <span class="name">{m.layers_greyscale()}</span>
          <Switch checked={greyscale} onchange={(event) => onGreyscale?.(event.currentTarget.checked)} />
        </label>
      {/if}
      <div class="archives">
        <label class="row" title={m.layers_history_title()}>
          <span class="name">{m.layers_history()}</span>
          <Switch checked={archives} onchange={(event) => onArchives(event.currentTarget.checked)} />
        </label>
        <p class="source">
          <a href={archive.url} target="_blank" rel="noreferrer">{archive.name}</a>
          by <a href={archive.maintainerUrl} target="_blank" rel="noreferrer">{archive.maintainer}</a>
        </p>
      </div>
      <div title={onGreyscale ? 'Fade the pixel art to see the map under it' : 'Fade the pixel art'}>
        {@render opacity('layers-art', m.layers_art_opacity(), art, onArt)}
      </div>
      <!-- Apart from the overlays, beneath a divider: they change how everything looks. -->
      <div class="looks">
        <span class="name" id="layers-theme">{m.layers_theme()}</span>
        <Segments options={THEMES} value={theme} labelledby="layers-theme" onChange={onTheme} />
        <span class="name" id="layers-style">{m.layers_style()}</span>
        <Segments options={STYLES} value={uiStyle} labelledby="layers-style" onChange={onStyle} />
      </div>
      {#if notifiable}
        <label
          class="row notify"
          title={notifyBlocked ? m.layers_notifications_blocked() : m.layers_notifications_title()}
        >
          <span class="name">{m.layers_notifications()}</span>
          <Switch
            bind:checked={notifying}
            disabled={notifyBusy || notifyBlocked}
            onchange={toggleNotifications}
          />
        </label>
      {/if}
      <MuseumLinks inPlayer />
    </div>
  {/if}
</div>

<style>
  .layers {
    position: relative;
    font: var(--size) / 1.4 var(--font);
    color: var(--text);
  }
  .toggle {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    padding: 0;
    color: inherit;
    cursor: pointer;
    --caelestis-bevel-size: 40px;
  }
  /* Pixel draws the button bevelled (caelestis-bevel) and the panel framed in ink
     (caelestis-surface). */
  :global([data-caelestis-style='classic']) .toggle {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  :global([data-caelestis-style='classic']) .toggle:is(:hover, [aria-expanded='true']) {
    background: var(--hover);
  }
  :global([data-caelestis-style='classic']) .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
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
    box-sizing: border-box;
    min-width: 200px;
    /* Leave the button, its 4px gap and both 12px margins. Keep the two appearance
       rows reachable even when the stacked playback bar takes up most of the view. */
    max-height: max(96px, 100dvh - var(--bar) - 100% - 28px);
    overflow-y: auto;
    scroll-padding-block: 12px;
    scrollbar-width: thin;
    padding: 4px 0;
  }
  .row,
  .opacity {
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
  /* Apart from how the map looks, beneath a divider: it reaches beyond the page. */
  .notify {
    margin-top: 4px;
    border-top: 1px solid var(--border);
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
    font-size: var(--size-small);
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
  /* Theme and style, each named beside its choices. */
  .looks {
    display: grid;
    grid-template-columns: auto auto;
    align-items: center;
    gap: 8px 12px;
    margin-top: 4px;
    padding: 8px 12px 4px;
    border-top: 1px solid var(--border);
  }
  kbd {
    min-width: 1.5em;
    padding: 0 4px;
    border: 1px solid var(--border);
    border-radius: min(4px, var(--radius));
    color: var(--muted);
    font: var(--size-tiny) / 18px var(--mono);
    text-align: center;
  }
</style>
