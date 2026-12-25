<script lang="ts">
  /** The regions around the middle of the map, nearest first, to pick one's ranking from. */
  import * as m from '@caelestis/i18n/messages'
  import { onDestroy, onMount } from 'svelte'
  import type { MapSize } from '../export.ts'
  import type { Place } from '../geo.ts'
  import { regionNames } from '../regions.ts'
  import { regionsNear } from './room.ts'
  import Status from './Status.svelte'

  type Props = {
    place: Place
    size: MapSize
    /** Covered by a card: the list stays as it is. */
    paused: boolean
    /** The region just left, whose row takes the focus back. */
    last: number | undefined
    onPoint: (region: number | undefined) => void
    onPick: (region: { id: number; name: string }) => void
  }
  let { place, size, paused, last, onPoint, onPick }: Props = $props()

  /** Enough to cover what a visitor zoomed in to a city sees around them. */
  const COUNT = 24
  /** The map rests this long before the list follows it. */
  const SETTLE_MS = 250

  let names = $state.raw<(region: number) => string>()
  let failed = $state(false)
  function load() {
    failed = false
    regionNames().then(
      (found) => (names = found),
      (error) => {
        console.error(error)
        failed = true
      },
    )
  }
  onMount(load)

  /** As text, so it only counts as changed when the regions or their order did. */
  const near = $derived(regionsNear(place, size, COUNT).join())
  let listed = $state('')
  /** While someone points at the list or moves through it, no row moves from under them. */
  let pointing = $state(false)
  let focusing = $state(false)
  $effect(() => {
    if (!listed) {
      listed = near
      return
    }
    if (pointing || focusing || paused || near === listed) return
    const next = near
    const timer = setTimeout(() => (listed = next), SETTLE_MS)
    return () => clearTimeout(timer)
  })

  let list = $state<HTMLElement>()
  let returned = false
  $effect(() => {
    if (!list || returned) return
    returned = true
    if (last === undefined) return
    const row = list.querySelector<HTMLElement>(`[data-region="${last}"]`)
    ;(row ?? list.querySelector('button'))?.focus()
  })
  onDestroy(() => onPoint(undefined))
</script>

{#if names}
  {@const nameOf = names}
  <ul
    bind:this={list}
    aria-label={m.rankings_nearby_regions()}
    onpointerenter={() => (pointing = true)}
    onpointerleave={() => {
      pointing = false
      onPoint(undefined)
    }}
    onfocusin={(event) => (focusing = event.target instanceof Element && event.target.matches(':focus-visible'))}
    onfocusout={() => {
      focusing = false
      onPoint(undefined)
    }}
  >
    {#each listed.split(',').map(Number) as id (id)}
      <li>
        <button
          data-region={id}
          onpointerenter={(event) => event.pointerType !== 'touch' && onPoint(id)}
          onfocus={(event) => event.currentTarget.matches(':focus-visible') && onPoint(id)}
          onclick={() => onPick({ id, name: nameOf(id) })}
        >
          <bdi>{nameOf(id)}</bdi>
        </button>
      </li>
    {/each}
  </ul>
{:else if failed}
  <Status text={m.rankings_regions_failed()} action={{ name: m.rankings_retry(), run: load }} />
{:else}
  <Status loading />
{/if}

<style>
  ul {
    margin: 0;
    padding: 4px 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    border-top: 1px solid var(--border);
    list-style: none;
    scrollbar-width: thin;
  }
  button {
    display: flex;
    align-items: center;
    width: 100%;
    height: 36px;
    padding: 0 12px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  button:hover {
    background: var(--hover);
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  bdi {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (pointer: coarse) {
    button {
      height: 44px;
    }
  }
</style>
