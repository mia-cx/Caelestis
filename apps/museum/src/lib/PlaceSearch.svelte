<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { Sentence, slot } from '@caelestis/ui/sentence'
  import { parseSpot, type Spot } from './geo.ts'
  import { createPlaceSearch, type Place, type PlaceKind } from './places/search.ts'

  /** What each kind of place is called in a result, so two places of one name tell apart. */
  const KIND: Record<PlaceKind, string> = $derived({
    country: m.place_country(),
    region: m.place_region(),
    city: m.place_city(),
    town: m.place_town(),
    village: m.place_village(),
    neighbourhood: m.place_neighbourhood(),
  })

  type Props = {
    /** The place index's base URL (see `createPlaceSearch`). */
    index: string
    /** Called with the place the viewer picked. */
    onSelect: (place: Place) => void
    /** Called with the coordinates the viewer typed or pasted (a map link counts), when they
     * pick "Go to". */
    onSpot: (spot: Spot) => void
  }

  let { index, onSelect, onSpot }: Props = $props()

  /** Wait this long after the last keystroke before searching. */
  const DEBOUNCE_MS = 120
  const LIMIT = 8

  const search = $derived(createPlaceSearch(index))
  const listId = 'place-results'

  let query = $state('')
  let places = $state<Place[]>([])
  let active = $state(0)
  let open = $state(false)
  let failed = $state(false)
  /** The search for the current text has answered, so an empty list means nothing matched. */
  let settled = $state(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AbortController | undefined
  let input: HTMLInputElement

  /** Coordinates in the field, offered first as "Go to". */
  const spot = $derived(parseSpot(query))
  /** The rows of the list: the "Go to" row, if any, then the places. */
  const rows = $derived(places.length + (spot ? 1 : 0))
  // Earlier results stay up while the next search runs, so the list doesn't flicker.
  const showList = $derived(open && query.trim() !== '' && (rows > 0 || settled))

  function onInput() {
    open = true
    settled = false
    active = 0
    clearTimeout(timer)
    pending?.abort()
    if (!query.trim() || parseSpot(query)) {
      places = []
      return
    }
    timer = setTimeout(run, DEBOUNCE_MS)
  }

  async function run() {
    const controller = new AbortController()
    pending = controller
    try {
      places = await search(query, { limit: LIMIT, signal: controller.signal })
      active = 0
      failed = false
      settled = true
    } catch {
      if (controller.signal.aborted) return
      failed = true
      settled = true
    }
  }

  /** Takes the viewer to the list's `row`. A click or tap ends the search: the field gives
   * up the focus before its text changes, so the browser takes down its caret, selection and
   * keyboard while the field still holds what was typed. From the keyboard the field keeps
   * the focus, to search again. */
  function accept(row: number, { pointer }: { pointer: boolean }) {
    if (pointer) input.blur()
    open = false
    if (spot && row === 0) return onSpot(spot)
    const place = places[row - (spot ? 1 : 0)]
    query = place.name
    onSelect(place)
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (open) open = false
      else query = ''
      return
    }
    if (!showList || rows === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      active = (active + step + rows) % rows
    } else if (event.key === 'Enter') {
      event.preventDefault()
      accept(active, { pointer: false })
    }
  }

  /** The row id the field points screen readers at. */
  function activeId(): string | undefined {
    if (!showList || rows === 0) return undefined
    if (spot && active === 0) return 'place-spot'
    return `place-${places[active - (spot ? 1 : 0)].id}`
  }

  /** "Île-de-France, France", from what the place is in. */
  function context(place: Place): string {
    return [place.region, place.country].filter(Boolean).join(', ')
  }
</script>

<div class="search">
  <input
    type="search"
    class="caelestis-field"
    placeholder={m.place_search()}
    aria-label={m.place_search()}
    role="combobox"
    aria-autocomplete="list"
    aria-expanded={showList}
    aria-controls={listId}
    aria-activedescendant={activeId()}
    autocomplete="off"
    autocapitalize="off"
    autocorrect="off"
    spellcheck="false"
    bind:this={input}
    bind:value={query}
    oninput={onInput}
    onkeydown={onKeydown}
    onfocus={() => (open = true)}
    onblur={() => (open = false)}
  />
  {#if showList}
    <div class="panel caelestis-surface">
      {#if !spot}
        {#snippet geonames()}<a href="https://www.geonames.org" target="_blank" rel="noreferrer">GeoNames</a>{/snippet}
        {#snippet licence()}<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>{/snippet}
        <p class="credit">
          <Sentence text={m.place_results_from({ geonames: slot('geonames'), licence: slot('licence') })} elements={{ geonames, licence }} />
        </p>
      {/if}
      <!-- A press in the list keeps the focus in the field, so the list is still there for the
           click that picks. mousedown is what moves the focus, for a mouse and for the mouse
           events a tap ends with, in every browser; cancelling pointerdown doesn't stop it
           everywhere. -->
      <ul id={listId} role="listbox" aria-label={m.place_places()} onmousedown={(event) => event.preventDefault()}>
        {#if spot}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            id="place-spot"
            role="option"
            aria-selected={active === 0}
            class:active={active === 0}
            onclick={() => accept(0, { pointer: true })}
            onpointermove={() => (active = 0)}
          >
            <span class="name">{m.place_go_to({ lat: spot.lat, lng: spot.lng })}</span>
          </li>
        {/if}
        {#each places as place, i (place.id)}
          {@const row = i + (spot ? 1 : 0)}
          <!-- The search field keeps focus and drives the list from the keyboard (combobox). -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            id={`place-${place.id}`}
            role="option"
            aria-selected={row === active}
            class:active={row === active}
            onclick={() => accept(row, { pointer: true })}
            onpointermove={() => (active = row)}
          >
            <span class="name">
              {place.name}
              {#if place.alias}<span class="alias">{place.alias}</span>{/if}
            </span>
            <span class="context">{[KIND[place.kind], context(place)].filter(Boolean).join(' · ')}</span>
          </li>
        {:else}
          {#if !spot}
            <li class="empty">{failed ? m.place_search_failed() : m.place_none()}</li>
          {/if}
        {/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .search {
    position: fixed;
    z-index: 1;
    top: 12px;
    left: 12px;
    /* Clear of the Layers button at the top right on narrow screens. */
    width: min(340px, calc(100vw - 76px));
    font: var(--size) / 1.4 var(--font);
    color: var(--text);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    height: 40px;
    padding: 0 12px;
    color: inherit;
    font: inherit;
  }
  input::placeholder {
    color: var(--muted);
  }
  /* Pixel draws the field as Wplace's (caelestis-field) and the results framed in ink
     (caelestis-surface). */
  :global([data-caelestis-style='classic']) input {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
    outline: none;
  }
  :global([data-caelestis-style='classic']) input:focus-visible {
    border-color: var(--accent);
  }
  :global([data-caelestis-style='classic']) .panel {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  /* The clear button, in the app's colours rather than the browser's blue. */
  input::-webkit-search-cancel-button {
    appearance: none;
    width: 14px;
    height: 14px;
    background: var(--muted);
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'%3E%3Cpath d='M3 3l8 8M11 3l-8 8' stroke='black' stroke-width='1.6' stroke-linecap='round'/%3E%3C/svg%3E");
    cursor: pointer;
  }
  input::-webkit-search-cancel-button:hover {
    background: var(--text);
  }
  .panel {
    margin-top: 4px;
    overflow: hidden;
  }
  .credit {
    margin: 0;
    padding: 6px 12px 2px;
    text-align: right;
    font-size: var(--size-tiny);
    color: var(--muted);
  }
  .credit a {
    color: inherit;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 4px 0;
  }
  li {
    display: flex;
    flex-direction: column;
    padding: 6px 12px;
    cursor: pointer;
  }
  li.active {
    background: var(--hover);
  }
  .name {
    font-weight: 500;
  }
  .alias,
  .context {
    color: var(--muted);
  }
  .alias {
    margin-left: 6px;
    font-weight: 400;
  }
  .context {
    font-size: var(--size-small);
  }
  .empty {
    color: var(--muted);
    cursor: default;
  }
</style>
