<script lang="ts" module>
  /** What the panel shows: a leaderboard, or an alliance's card, with the leaderboard it was
   * opened from kept behind it. */
  export type Opened = {
    board: boolean
    alliance?: { id: number; name: string; focus: boolean; side?: 'left' | 'right' }
  }
</script>

<script lang="ts">
  /** The leaderboards and the alliance card (DESIGN.md): one surface beside the tools, a sheet
   * on a phone. */
  import * as m from '@caelestis/i18n/messages'
  import { tick } from 'svelte'
  import type { MapSize, Rect } from '../export.ts'
  import type { Place } from '../geo.ts'
  import PanelButton from '../PanelButton.svelte'
  import type { Player } from '../player.ts'
  import AllianceCard from './AllianceCard.svelte'
  import Board from './Board.svelte'
  import { panelRoom } from './room.ts'
  import type { Rankings } from './types.ts'

  type Props = {
    rankings: Rankings
    player: Player
    /** The moment on screen, in Unix milliseconds; in a comparison, the timeline's side. */
    t: number
    /** The moment of the side an alliance was opened on. */
    allianceT: number
    place: Place
    size: MapSize
    opened: Opened
    onChange: (opened: Opened) => void
    onVisit: (area: Rect) => void
    onSeek: (t: number) => void
    onRegion: (region: number | undefined) => void
    onClose: () => void
  }
  let { rankings, player, t, allianceT, place, size, opened, onChange, onVisit, onSeek, onRegion, onClose }: Props = $props()

  /** What the map shows around a headquarters, in canvas pixels: most claim 250 a side. */
  const AROUND_HQ = 200

  const room = $derived(panelRoom(size))
  let panel: HTMLElement
  /** What opened the card, for the focus to return to. */
  let origin: Element | null = null

  function openAlliance({ id, name }: { id: number; name: string }) {
    origin = document.activeElement
    onChange({ board: true, alliance: { id, name, focus: true } })
  }

  async function back() {
    onChange({ board: true })
    await tick()
    if (origin instanceof HTMLElement && panel.contains(origin)) origin.focus()
  }
</script>

{#snippet close()}
  <PanelButton icon="close" aria-label={m.common_close()} title={m.export_close_title()} onclick={onClose} />
{/snippet}

<section
  bind:this={panel}
  class="panel caelestis-panel-surface"
  class:sheet={room.sheet}
  aria-label={m.rankings_leaderboards()}
  style:width={room.width && `${room.width}px`}
  style:top={room.top && `${room.top}px`}
  style:right={room.right && `${room.right}px`}
  style:height={room.sheet ? `${room.height}px` : undefined}
  style:max-height={`${room.height}px`}
>
  {#if opened.board}
    <Board
      {rankings}
      {t}
      {place}
      {size}
      hidden={!!opened.alliance}
      onAlliance={openAlliance}
      {onVisit}
      {onSeek}
      {onRegion}
      {close}
    />
  {/if}
  {#if opened.alliance}
    {#key opened.alliance.id}
      <AllianceCard
        {rankings}
        {player}
        t={allianceT}
        {...opened.alliance}
        onBack={opened.board ? back : undefined}
        onVisit={([x, y]) =>
          onVisit({ x: [x - AROUND_HQ, x + AROUND_HQ], y: [y - AROUND_HQ, y + AROUND_HQ] })}
        {onSeek}
        {close}
      />
    {/key}
  {/if}
</section>

<style>
  /* Over the credits and the map mode where they meet, under the Layers menu. */
  .panel {
    position: fixed;
    z-index: 2;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    color: var(--text);
    font: var(--size) / 1.4 var(--font);
  }
  :global([data-caelestis-style='classic']) .panel {
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  .panel > :global(header) {
    flex: none;
  }
  /* On a phone: along the bottom, above the control bar, and always as tall, so its controls stay
     under the thumb. */
  .sheet {
    right: 12px;
    bottom: calc(var(--bar) + 12px);
    left: 12px;
  }
  .sheet > :global(:is(.board, .body)),
  .sheet :global(.list) {
    flex: 1;
  }
</style>
