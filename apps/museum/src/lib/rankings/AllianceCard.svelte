<script lang="ts">
  /** An alliance as it was at the moment on screen, or as last recorded before it. */
  import * as m from '@caelestis/i18n/messages'
  import { getLocale } from '@caelestis/i18n/runtime'
  import { onMount, type Snippet } from 'svelte'
  import PanelButton from '../PanelButton.svelte'
  import { createFollower, type Shown } from './follow.ts'
  import HeadquartersPicture from './HeadquartersPicture.svelte'
  import { formatDay, toFirstRecording } from './moment.ts'
  import Picture from './Picture.svelte'
  import Status from './Status.svelte'
  import type { Alliance, Rankings } from './types.ts'

  type Props = {
    rankings: Rankings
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
  let { rankings, t, id, name, focus, onBack, onVisit, onSeek, close }: Props = $props()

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
    <dl>
      <div><dt>{m.alliance_pixels()}</dt><dd>{number.format(alliance.pixels)}</dd></div>
      <div><dt>{m.alliance_members()}</dt><dd>{number.format(alliance.members)}</dd></div>
      <div><dt>{m.alliance_founded()}</dt><dd>{formatDay(alliance.created, locale)}</dd></div>
    </dl>
    {#if headquarters?.image}
      {#key headquarters.image}
        <HeadquartersPicture src={headquarters.image} name={alliance.name} />
      {/key}
    {/if}
    {#if headquarters}
      <button class="visit caelestis-bevel" onclick={() => onVisit(headquarters.at)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M8 14.5C5 11 3.5 8.7 3.5 6.5a4.5 4.5 0 0 1 9 0C12.5 8.7 11 11 8 14.5Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
          <circle cx="8" cy="6.5" r="1.5" fill="currentColor" />
        </svg>
        {m.alliance_show_on_map()}
      </button>
    {/if}
    {#if alliance.description}<p class="description" dir="auto">{alliance.description}</p>{/if}
  {:else if shown.state === 'loading'}
    <Status loading />
  {:else if shown.state === 'failed'}
    <Status text={m.alliance_failed()} action={{ name: m.rankings_retry(), run: follower.retry }} />
  {:else}
    <Status
      text={m.rankings_nothing()}
      action={toFirstRecording(t, rankings.start.alliances, onSeek)}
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
  dl {
    display: flex;
    flex: none;
    justify-content: space-between;
    gap: 12px;
    margin: 0;
    padding: 12px;
  }
  dt {
    color: var(--muted);
    font-size: var(--size-small);
  }
  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
  .visit {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 32px;
    margin: 0 12px 12px;
    color: var(--text);
    font: 500 var(--size) var(--font);
    cursor: pointer;
    --caelestis-bevel-size: 32px;
  }
  :global([data-caelestis-style='classic']) .visit {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--raised);
  }
  :global([data-caelestis-style='classic']) .visit:hover {
    background: var(--hover);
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
