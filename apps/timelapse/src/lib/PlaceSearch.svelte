<script lang="ts">
  import { createPlaceSearch, type Place, type PlaceKind } from './places/search.ts'

  /** What each kind of place is called in a result, so two places of one name tell apart. */
  const KIND: Record<PlaceKind, string> = {
    country: 'Country',
    region: 'Region',
    city: 'City',
    town: 'Town',
    village: 'Village',
    neighbourhood: 'Neighbourhood',
  }

  type Props = {
    /** The place index's base URL (see `createPlaceSearch`). */
    index: string
    /** Called with the place the viewer picked. */
    onSelect: (place: Place) => void
  }

  let { index, onSelect }: Props = $props()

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

  // Earlier results stay up while the next search runs, so the list doesn't flicker.
  const showList = $derived(open && query.trim() !== '' && (places.length > 0 || settled))

  function onInput() {
    open = true
    settled = false
    clearTimeout(timer)
    pending?.abort()
    if (!query.trim()) {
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

  function pick(place: Place) {
    query = place.name
    open = false
    onSelect(place)
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (open) open = false
      else query = ''
      return
    }
    if (!showList || places.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      active = (active + step + places.length) % places.length
    } else if (event.key === 'Enter') {
      event.preventDefault()
      pick(places[active])
    }
  }

  /** "Île-de-France, France", from what the place is in. */
  function context(place: Place): string {
    return [place.region, place.country].filter(Boolean).join(', ')
  }
</script>

<div class="search">
  <input
    type="search"
    placeholder="Search places"
    aria-label="Search places"
    role="combobox"
    aria-autocomplete="list"
    aria-expanded={showList}
    aria-controls={listId}
    aria-activedescendant={showList && places.length ? `place-${places[active].id}` : undefined}
    autocomplete="off"
    spellcheck="false"
    bind:value={query}
    oninput={onInput}
    onkeydown={onKeydown}
    onfocus={() => (open = true)}
    onblur={() => (open = false)}
  />
  {#if showList}
    <div class="panel">
      <p class="credit">
        Results from <a href="https://www.geonames.org" target="_blank" rel="noreferrer">GeoNames</a>
        (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>)
      </p>
      <ul id={listId} role="listbox" aria-label="Places">
        {#each places as place, i (place.id)}
          <!-- The search field keeps focus and drives the list from the keyboard (combobox). -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            id={`place-${place.id}`}
            role="option"
            aria-selected={i === active}
            class:active={i === active}
            onpointerdown={(event) => event.preventDefault()}
            onclick={() => pick(place)}
            onpointermove={() => (active = i)}
          >
            <span class="name">
              {place.name}
              {#if place.alias}<span class="alias">{place.alias}</span>{/if}
            </span>
            <span class="context">{[KIND[place.kind], context(place)].filter(Boolean).join(' · ')}</span>
          </li>
        {:else}
          <li class="empty">{failed ? "Search isn't answering. Try again." : 'No places found'}</li>
        {/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .search {
    position: fixed;
    top: 12px;
    left: 12px;
    width: min(340px, calc(100vw - 24px));
    font: 14px/1.4 system-ui, sans-serif;
    color: var(--text);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    height: 40px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
    color: inherit;
    font: inherit;
    outline: none;
  }
  input::placeholder {
    color: var(--muted);
  }
  input:focus-visible {
    border-color: var(--accent);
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
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
    overflow: hidden;
  }
  .credit {
    margin: 0;
    padding: 6px 12px 2px;
    text-align: right;
    font-size: 11px;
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
    font-size: 12px;
  }
  .empty {
    color: var(--muted);
    cursor: default;
  }
</style>
