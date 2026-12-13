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
    color: #e4e4e7;
  }
  input {
    box-sizing: border-box;
    width: 100%;
    height: 40px;
    padding: 0 12px;
    border: 1px solid #2c2e34;
    border-radius: 8px;
    background: #1b1c20f2;
    color: inherit;
    font: inherit;
    outline: none;
  }
  input::placeholder {
    color: #8b8d94;
  }
  input:focus-visible {
    border-color: #5fb3a8;
  }
  .panel {
    margin-top: 4px;
    border: 1px solid #2c2e34;
    border-radius: 8px;
    background: #1b1c20f2;
    overflow: hidden;
  }
  .credit {
    margin: 0;
    padding: 6px 12px 2px;
    text-align: right;
    font-size: 11px;
    color: #8b8d94;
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
    background: #2a2c32;
  }
  .name {
    font-weight: 500;
  }
  .alias,
  .context {
    color: #8b8d94;
  }
  .alias {
    margin-left: 6px;
    font-weight: 400;
  }
  .context {
    font-size: 12px;
  }
  .empty {
    color: #8b8d94;
    cursor: default;
  }
</style>
