<script lang="ts">
  /** A leaderboard as it stood at the moment on screen: the world's, or the region's in view. */
  import * as m from '@caelestis/i18n/messages'
  import { getLocale } from '@caelestis/i18n/runtime'
  import type { Snippet } from 'svelte'
  import type { MapSize, Rect } from '../export.ts'
  import type { Place } from '../geo.ts'
  import { regionNames } from '../regions.ts'
  import Segments from '../Segments.svelte'
  import { countryName } from './countries.ts'
  import Flag from './Flag.svelte'
  import { createFollower, type Shown } from './follow.ts'
  import { formatMinute, RECORDED_FROM } from './moment.ts'
  import Picture from './Picture.svelte'
  import { regionArea, regionInView } from './room.ts'
  import Status from './Status.svelte'
  import type { BoardKind, Period, Ranking, Rankings, Row } from './types.ts'

  type Props = {
    rankings: Rankings
    t: number
    place: Place
    size: MapSize
    /** Covered by an alliance's card: it keeps its place, and asks for nothing. */
    hidden: boolean
    onAlliance: (row: { id: number; name: string }) => void
    onVisit: (area: Rect) => void
    onSeek: (t: number) => void
    /** Takes the region ranked, for the map to outline; undefined while none is. */
    onRegion: (region: number | undefined) => void
    close: Snippet
  }
  let { rankings, t, place, size, hidden, onAlliance, onVisit, onSeek, onRegion, close }: Props = $props()

  /** The map rests this long before the ranking moves to the region now in view. */
  const SETTLE_MS = 250

  const AREAS: { value: 'world' | 'region'; name: string }[] = $derived([
    { value: 'world', name: m.rankings_world() },
    { value: 'region', name: m.rankings_this_region() },
  ])
  const PERIODS: { value: Period; name: string }[] = $derived([
    { value: 'today', name: m.rankings_today() },
    { value: 'week', name: m.rankings_week() },
    { value: 'month', name: m.rankings_month() },
    { value: 'all-time', name: m.rankings_all_time() },
  ])
  let area = $state<'world' | 'region'>('world')
  let picked = $state<BoardKind>('player')
  let period = $state<Period>('today')
  /** A region ranks only its players and alliances. */
  const kind = $derived(area === 'region' && picked !== 'alliance' ? 'player' : picked)
  const KINDS: { value: BoardKind; name: string }[] = $derived([
    { value: 'player', name: m.rankings_players() },
    { value: 'alliance', name: m.rankings_alliances() },
    ...(area === 'world'
      ? [
          { value: 'country' as const, name: m.rankings_countries() },
          { value: 'region' as const, name: m.rankings_regions() },
        ]
      : []),
  ])

  const inView = $derived(regionInView(place, size))
  let region = $state<number>()
  $effect(() => {
    if (area === 'world') region = undefined
    else if (region === undefined) region = inView
    else if (region !== inView) {
      const next = inView
      const timer = setTimeout(() => (region = next), SETTLE_MS)
      return () => clearTimeout(timer)
    }
  })

  $effect(() => onRegion(hidden ? undefined : region))
  $effect(() => () => onRegion(undefined))

  let nameOf = $state.raw<(region: number) => string>()
  $effect(() => {
    if (area === 'region') regionNames().then((names) => (nameOf = names), console.error)
  })

  let shown = $state.raw<Shown<Ranking>>({ state: 'loading' })
  const follower = createFollower<Ranking>((next) => (shown = next), ({ at }) => at)
  $effect(() => () => follower.stop())
  const moment = $derived(t)
  $effect(() => {
    if (hidden) return
    const [what, when] = [kind, period]
    if (area === 'world') {
      const ask = (at: number, signal: AbortSignal) => rankings.world(what, when, at, signal)
      follower.want({ subject: `${what}/${when}`, t: moment, ask })
    } else if (region !== undefined && what !== 'country' && what !== 'region') {
      const here = region
      const ask = (at: number, signal: AbortSignal) => rankings.region(here, what, at, signal)
      follower.want({ subject: `${here}/${what}`, t: moment, ask })
    }
  })

  const ranking = $derived(shown.state === 'ready' ? shown.answer : undefined)
  const locale = $derived(getLocale())
  const number = $derived(new Intl.NumberFormat(locale))

  /** A region nobody painted that day has an empty board, or none at all. */
  const nobody = $derived(kind === 'alliance' ? m.rankings_no_alliance() : m.rankings_nobody())

  /** The list's height is kept while another loads, so the panel doesn't jump. */
  let list = $state<HTMLElement>()
  let height = $state(0)
  let kept = $state(10_000)
  $effect(() => {
    if (shown.state !== 'loading' && !hidden && height) kept = height
  })
  // Another board starts at its top; the same one at another moment stays where it was.
  const board = $derived(`${kind}/${area}/${period}/${region}`)
  $effect(() => {
    void board
    list?.scrollTo(0, 0)
  })
</script>

{#snippet cells(row: Row, i: number)}
  <span class="rank">{number.format(i + 1)}</span>
  <span class="picture">
    {#if kind === 'player' || kind === 'alliance'}
      <Picture
        src={row.picture}
        seed={row.seed || (kind === 'alliance' ? `alliance-${row.id}` : String(row.id))}
        size={32}
        pixelated={kind === 'player'}
        lazy
      />
    {:else}
      <Flag country={(kind === 'country' ? row.id : row.country) ?? 0} width={32} />
    {/if}
  </span>
  <span class="who">
    <span class="name">
      <bdi>{kind === 'country' ? countryName(row.id, locale) : row.name}</bdi>
      {#if kind === 'player' && row.country}
        <Flag country={row.country} width={16} name={countryName(row.country, locale)} />
      {/if}
    </span>
    {#if kind === 'player' && row.alliance}
      {@const alliance = row.alliance}
      <button class="alliance" onclick={() => onAlliance(alliance)}><bdi>{alliance.name}</bdi></button>
    {:else if kind === 'region' && row.country}
      <span class="second">{countryName(row.country, locale)}</span>
    {/if}
  </span>
  <span class="pixels">{number.format(row.pixels)}</span>
{/snippet}

<div class="board" {hidden}>
  <header>
    <div class="area">
      <Segments options={AREAS} value={area} label={m.rankings_area()} onChange={(next) => (area = next)} />
    </div>
    {@render close()}
  </header>
  <div class="choices">
    <Segments options={KINDS} value={kind} label={m.rankings_ranked()} onChange={(next) => (picked = next)} />
    {#if area === 'world'}
      <Segments options={PERIODS} value={period} label={m.rankings_period()} onChange={(next) => (period = next)} />
    {:else}
      <p class="region"><bdi>{region !== undefined && nameOf ? nameOf(region) : ''}</bdi></p>
    {/if}
  </div>
  <p class="when">
    {#if ranking}{m.rankings_as_of({ time: formatMinute(ranking.at, locale) })}{/if}
  </p>
  <div
    class="list"
    bind:this={list}
    bind:clientHeight={height}
    aria-busy={shown.state === 'loading'}
    style:height={shown.state === 'loading' ? `${kept}px` : undefined}
  >
    {#if shown.state === 'loading'}
      <Status loading />
    {:else if shown.state === 'failed'}
      <Status text={m.rankings_failed()} action={{ name: m.rankings_retry(), run: follower.retry }} />
    {:else if !ranking}
      <Status
        text={area === 'region' && t >= RECORDED_FROM.boards ? nobody : m.rankings_nothing()}
        action={t < RECORDED_FROM.boards
          ? { name: m.rankings_first(), run: () => onSeek(RECORDED_FROM.boards) }
          : undefined}
      />
    {:else if ranking.rows.length === 0}
      <Status text={nobody} />
    {:else}
      <ol>
        {#each ranking.rows as row, i (row.id)}
          {@const at = row.at}
          <li>
            {#if kind === 'alliance'}
              <button class="row" onclick={() => onAlliance(row)}>{@render cells(row, i)}</button>
            {:else if kind === 'region' && at}
              <button
                class="row"
                title={m.rankings_go_to({ place: row.name })}
                onclick={() => onVisit(regionArea(row.id))}
              >
                {@render cells(row, i)}
              </button>
            {:else}
              <div class="row">{@render cells(row, i)}</div>
            {/if}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
</div>

<style>
  .board {
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    min-height: 0;
  }
  .board[hidden] {
    display: none;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 8px 8px 12px;
  }
  .area {
    flex: 1;
  }
  /* What the panel ranks heads it, at the panel's size, as Share or Download heads theirs. */
  .area :global(button) {
    font-size: var(--size);
    font-weight: 500;
  }
  .choices {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 0 12px;
  }
  .choices :global(button) {
    padding: 0 4px;
  }
  /* As tall as the periods it stands in for. */
  .region {
    overflow: hidden;
    height: 28px;
    margin: 0;
    font: 500 var(--size) / 28px var(--font);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global([data-caelestis-style='classic']) .region {
    height: 30px;
    line-height: 30px;
  }
  .when {
    min-height: 1.4em;
    margin: 0;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    color: var(--muted);
    font-size: var(--size-small);
    font-variant-numeric: tabular-nums;
  }
  .list {
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  ol {
    margin: 0;
    padding: 4px 0;
    list-style: none;
  }
  .row {
    box-sizing: border-box;
    display: grid;
    grid-template-columns: 2.5ch 32px minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 44px;
    padding: 0 12px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
  }
  button.row {
    cursor: pointer;
  }
  button.row:hover {
    background: var(--hover);
  }
  .rank {
    color: var(--muted);
    font-size: var(--size-small);
    font-variant-numeric: tabular-nums;
    text-align: end;
  }
  .who {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    line-height: 1.25;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
  }
  bdi {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .alliance,
  .second {
    max-width: 100%;
    padding: 0;
    overflow: hidden;
    border: 0;
    background: none;
    color: var(--muted);
    font: var(--size-small) / 1.25 var(--font);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .alliance {
    display: flex;
    position: relative;
    overflow: visible;
    cursor: pointer;
  }
  /* The row holds nothing else to press, so the whole height beside the picture does. */
  .alliance::after {
    content: '';
    position: absolute;
    inset: -22px -8px -8px;
  }
  .alliance:hover {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .pixels {
    font-variant-numeric: tabular-nums;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .alliance:focus-visible {
    outline-offset: 2px;
  }
</style>
