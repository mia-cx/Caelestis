<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { getLocale } from '@caelestis/i18n/runtime'
  import { eventsAt, type WplaceEvent } from './events.ts'
  import { type MapSize, type Rect, screenRect } from './export.ts'
  import type { Place } from './geo.ts'

  type Props = {
    place: Place
    size: MapSize
    /** The moment on screen, in Unix milliseconds: events show while they ran. */
    t: number
    /** The part of the map's width this moment fills, as percentages from the left. */
    from?: number
    to?: number
    /** Takes the viewer to an event's area. */
    onVisit: (area: Rect) => void
    onwheel: (event: WheelEvent & { currentTarget: HTMLElement }) => void
  }
  let { place, size, t, from = 0, to = 100, onVisit, onwheel }: Props = $props()

  /** An area smaller than this on screen, in CSS pixels, shows as its icon alone. */
  const FRAMED_AT = 64
  /** How far above its frame a badge starts, in CSS pixels: its own height and a gap. */
  const BADGE_ABOVE = 41
  /** The closest a badge comes to the map's left and top edges, clear of the search field. */
  const BADGE_MIN = { left: 12, top: 60 }
  const NAMES: Record<WplaceEvent['id'], () => string> = {
    'territory-2026': m.museum_event_territory,
    'christmas-2026': m.museum_event_christmas,
    'record-2026': m.museum_event_record,
  }

  /** Every area of the events running at this moment. */
  const marks = $derived(
    eventsAt(t).flatMap(({ areas, ...event }) => areas.map((area) => ({ ...event, area }))),
  )
  /** Where this moment's part of the map starts and ends, in CSS pixels. */
  const west = $derived((size.width * from) / 100)
  const east = $derived((size.width * to) / 100)

  type Box = ReturnType<typeof screenRect>
  /** A framed area's badge sits above its top left corner. While that is out of view it moves
   * along the frame's visible part, and it leaves with the frame. */
  const badgeAt = ({ left, top, width, height }: Box) => ({
    left: Math.min(Math.max(left - 5, west + BADGE_MIN.left), left + width),
    top: Math.min(Math.max(top - BADGE_ABOVE, BADGE_MIN.top), top + height),
  })
  /** Whether any of the area is in view, give or take a badge. Without it the badge goes, so the
   * keyboard never lands on one that can't be seen. */
  const shows = ({ left, top, width, height }: Box) => {
    // An area too small to frame has its icon centred on it, reaching past it on every side.
    const past = width < FRAMED_AT ? BADGE_ABOVE / 2 : 0
    return (
      left - BADGE_ABOVE < east &&
      left + width + past > west &&
      top - BADGE_ABOVE < size.height &&
      top + height + past > 0
    )
  }
  /** Whether the area fills the view, leaving no frame to see. */
  const fills = ({ left, top, width, height }: Box) =>
    left < west && top < 0 && left + width > east && top + height > size.height

  const days = $derived(new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long', timeZone: 'UTC' }))
</script>

<div class="events" style:height={`${size.height}px`} style:clip-path={`inset(0 ${100 - to}% 0 ${from}%)`}>
  {#each marks as { id, area, start, end } (area)}
    {@const box = screenRect(place, area, size)}
    {@const framed = box.width >= FRAMED_AT}
    {@const name = NAMES[id]()}
    {@const badge = framed ? badgeAt(box) : { left: box.left + box.width / 2, top: box.top + box.height / 2 }}
    {#if framed}
      <div
        class={['frame', id]}
        style:left={`${box.left}px`}
        style:top={`${box.top}px`}
        style:width={`${box.width}px`}
        style:height={`${box.height}px`}
      ></div>
    {/if}
    {#if shows(box) && !fills(box)}
      <button
        class={['caelestis-bevel', { spot: !framed }]}
        style:left={`${badge.left}px`}
        style:top={`${badge.top}px`}
        aria-label={name}
        title={`${name}, ${days.formatRange(start, end - 1)}`}
        onclick={() => onVisit(area)}
        {onwheel}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" shape-rendering="crispEdges" aria-hidden="true">
          {#if id === 'christmas-2026'}
            <path fill="#0eb968" d="M7 3h2v2h1v2h1v2h2v2h1v2H2v-2h1V9h2V7h1V5h1z" />
            <path fill="#95682a" d="M7 13h2v2H7z" />
            <path fill="#f9dd3b" d="M7 1h2v2H7zM9 8h1v1H9zM5 11h1v1H5z" />
            <path fill="#ed1c24" d="M7 6h1v1H7zM10 11h1v1h-1z" />
          {:else if id === 'record-2026'}
            <path fill="#f6aa09" d="M4 2h8v5h-1v1h-1v1H6V8H5V7H4zM2 3h2v1H3v2h1v1H2zM12 3h2v4h-2V6h1V4h-1zM7 9h2v3H7z" />
            <path fill="#f9dd3b" d="M5 3h2v4H6V6H5z" />
            <path fill="#95682a" d="M5 12h6v2H5z" />
          {:else}
            <path fill="#4093e4" d="M2 2h6v6H2z" />
            <path fill="#ff7f27" d="M8 2h6v6H8z" />
            <path fill="#aa38b9" d="M2 8h6v6H2z" />
            <path fill="#13e67b" d="M8 8h6v6H8z" />
          {/if}
        </svg>
        {#if framed}<span>{name}</span>{/if}
      </button>
    {/if}
  {/each}
</div>

<style>
  .events {
    position: fixed;
    inset: 0 0 auto;
    overflow: hidden;
    pointer-events: none;
  }
  .frame, button {
    position: absolute;
  }
  /* Around the area rather than over its edge, so no pixel of the art is covered. The dark line
     outside keeps the frame visible on any art. */
  .frame::before {
    content: '';
    position: absolute;
    inset: -4px;
    border: 4px solid;
    outline: 1px solid var(--caelestis-pixel-ink);
  }
  .christmas-2026::before {
    border-image: repeating-linear-gradient(-45deg, #ed1c24 0 8px, #ffffff 8px 16px) 4;
  }
  .record-2026::before {
    border-image: repeating-linear-gradient(-45deg, #f6aa09 0 8px, #f9dd3b 8px 16px) 4;
  }
  /* Each team's colour at its own corner of the arena. */
  .territory-2026::before {
    border-image: conic-gradient(#ff7f27 25%, #13e67b 0 50%, #aa38b9 0 75%, #4093e4 0) 4;
  }
  button {
    --caelestis-bevel-size: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    box-sizing: border-box;
    min-width: 32px;
    height: 32px;
    padding: 0 7px;
    color: var(--text);
    font: var(--size-small) / 1 var(--font);
    white-space: nowrap;
    cursor: pointer;
    pointer-events: auto;
  }
  /* Too small to frame: the icon alone, centred on the area. */
  .spot {
    translate: -50% -50%;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  :global([data-caelestis-style='classic']) button {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-glass);
  }
  :global([data-caelestis-style='classic']) button:hover {
    background: var(--hover);
  }
</style>
