<script lang="ts">
  /** An alliance as it was at the moment on screen, or as last recorded before it. */
  import * as m from '@caelestis/i18n/messages'
  import { getLocale } from '@caelestis/i18n/runtime'
  import { onMount, type Snippet } from 'svelte'
  import PanelButton from '../PanelButton.svelte'
  import type { Player } from '../player.ts'
  import { createFollower, type Shown } from './follow.ts'
  import HeadquartersPicture from './HeadquartersPicture.svelte'
  import { formatDay, RECORDED_FROM } from './moment.ts'
  import Picture from './Picture.svelte'
  import Status from './Status.svelte'
  import type { Alliance, Rankings } from './types.ts'

  type Props = {
    rankings: Rankings
    player: Player
    t: number
    id: number
    /** Its name where it was opened, until its record is there. */
    name: string
    /** Whether the keyboard opened it, or what had the focus is gone: the card takes it. */
    focus: boolean
    /** Returns to the leaderboard it was opened from. */
    onBack: (() => void) | undefined
    onVisit: (at: [x: number, y: number]) => void
    onSeek: (t: number) => void
    close: Snippet
  }
  let { rankings, player, t, id, name, focus, onBack, onVisit, onSeek, close }: Props = $props()

  let shown = $state.raw<Shown<Alliance>>({ state: 'loading' })
  const follower = createFollower<Alliance>((next) => (shown = next), ({ recorded }) => recorded)
  $effect(() => () => follower.stop())
  const moment = $derived(t)
  $effect(() => {
    const which = id
    const ask = (at: number, signal: AbortSignal) => rankings.alliance(which, at, signal)
    follower.want({ subject: String(which), t: moment, ask })
  })

  const alliance = $derived(shown.state === 'ready' ? shown.answer : undefined)
  const locale = $derived(getLocale())
  const number = $derived(new Intl.NumberFormat(locale))

  let heading: HTMLElement
  onMount(() => {
    if (focus) heading.focus()
  })
</script>

<header>
  {#if onBack}
    <PanelButton icon="back" aria-label={m.rankings_back()} title={m.rankings_back()} onclick={onBack} />
  {/if}
  <Picture src={alliance?.picture} seed={alliance?.seed || `alliance-${id}`} size={40} />
  <div class="title">
    <h2 bind:this={heading} tabindex="-1"><bdi>{alliance?.name ?? name}</bdi></h2>
    <p>{#if alliance}{m.alliance_as_of({ date: formatDay(alliance.recorded, locale) })}{/if}</p>
  </div>
  {@render close()}
</header>

<div class="body" aria-busy={shown.state === 'loading'}>
  {#if alliance}
    {@const headquarters = alliance.headquarters}
    {#if alliance.banner}<img class="banner" src={alliance.banner} alt="" draggable="false" />{/if}
    <div class="facts">
      <dl>
        <div><dt>{m.alliance_pixels()}</dt><dd>{number.format(alliance.pixels)}</dd></div>
        <div><dt>{m.alliance_members()}</dt><dd>{number.format(alliance.members)}</dd></div>
        <div><dt>{m.alliance_founded()}</dt><dd>{formatDay(alliance.created, locale)}</dd></div>
      </dl>
      {#if headquarters}
        <button
          class="headquarters"
          title={m.alliance_go_to_hq()}
          onclick={() => onVisit(headquarters.at)}
        >
          <HeadquartersPicture {player} at={headquarters.at} t={alliance.recorded} />
          <span>{m.alliance_headquarters()}</span>
        </button>
      {/if}
    </div>
    {#if alliance.description}<p class="description" dir="auto">{alliance.description}</p>{/if}
  {:else if shown.state === 'loading'}
    <Status loading />
  {:else if shown.state === 'failed'}
    <Status text={m.alliance_failed()} action={{ name: m.rankings_retry(), run: follower.retry }} />
  {:else}
    <Status
      text={m.rankings_nothing()}
      action={t < RECORDED_FROM.alliances
        ? { name: m.rankings_first(), run: () => onSeek(RECORDED_FROM.alliances) }
        : undefined}
    />
  {/if}
</div>

<style>
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 8px 12px 12px;
  }
  .title {
    flex: 1;
    min-width: 0;
  }
  h2 {
    overflow: hidden;
    margin: 0;
    font: 600 var(--size) / 1.4 var(--font);
    outline: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title p {
    min-height: 1.4em;
    margin: 0;
    color: var(--muted);
    font-size: var(--size-small);
  }
  .body {
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    border-top: 1px solid var(--border);
    scrollbar-width: thin;
  }
  /* Shrinks where the panel has less room, as every state then scrolls. */
  .body[aria-busy='true'] {
    height: 200px;
  }
  .banner {
    display: block;
    flex: none;
    width: 100%;
    aspect-ratio: 3;
    background: var(--raised);
    object-fit: cover;
  }
  .facts {
    display: flex;
    flex: none;
    justify-content: space-between;
    gap: 12px;
    padding: 12px;
  }
  dl {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;
    margin: 0;
  }
  dt {
    color: var(--muted);
    font-size: var(--size-small);
  }
  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
  /* The headquarters as it looked on the map, over its name, in the badges' blue. */
  .headquarters {
    display: flex;
    flex: none;
    flex-direction: column;
    padding: 0;
    border: 2px solid #615dff;
    background: var(--background);
    color: #fff;
    cursor: pointer;
  }
  .headquarters span {
    padding: 5px 4px;
    background: #4f4bd8;
    font: 500 var(--size-small) / 1.2 var(--font);
    text-align: center;
  }
  .headquarters:hover span {
    background: #615dff;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .description {
    flex: none;
    margin: 0;
    padding: 12px;
    border-top: 1px solid var(--border);
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
</style>
