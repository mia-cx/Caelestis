<script lang="ts">
  /** Alliance headquarters over the map (DESIGN.md): Wplace's framed picture with a pointer to
   * the spot, the same size at every zoom. The map keeps every gesture, even one that starts on a
   * badge: this only watches for a press that doesn't move. */
  import * as m from '@caelestis/i18n/messages'
  import type { MapSize } from '../export.ts'
  import type { Place } from '../geo.ts'
  import { arrange, BADGE, type Badge, badgeAt, DOT, neighbour, type Placed, placeBadges } from './badges.ts'
  import { createFollower } from './follow.ts'
  import Picture from './Picture.svelte'
  import type { Headquarters, Rankings } from './types.ts'

  type Props = Place & {
    rankings: Rankings
    size: MapSize
    /** The moment on screen, in Unix milliseconds. */
    t: number
    /** The part of the map's width this moment fills, as percentages from the left. */
    from?: number
    to?: number
    /** The alliance whose card is open: its badge keeps its name. */
    open: number | undefined
    /** Whether a pointer event at this height lands on the map rather than a control over it. */
    isMap: (target: EventTarget | null, y: number) => boolean
    /** Opens an alliance's card, from the keyboard or else a pointer. */
    onOpen: (hq: Headquarters, keyboard: boolean) => void
  }
  let { lat, lng, zoom, rankings, size, t, from = 0, to = 100, open, isMap, onOpen }: Props = $props()

  /** How far a press may move and still open a badge, in CSS pixels, and how long a finger may
   * stay: longer opens the map's menu. */
  const SLOP = 6
  const TAP_MS = 500
  /** A label's height with its gap, and how near the map's edge one comes. */
  const LABEL = 36
  const LABEL_EDGE = 8

  // The page hands all of these over again on every tick of playback. Compared here, only a real
  // change moves a badge or asks for others.
  const source = $derived(rankings)
  const box = $derived(size)
  const latitude = $derived(lat)
  const longitude = $derived(lng)
  const level = $derived(zoom)
  const moment = $derived(t)

  let badges = $state.raw<Badge[]>([])
  $effect(() => {
    const asked = source
    const follower = createFollower<Headquarters[]>((shown) => {
      badges = shown.state === 'ready' ? arranged(shown.answer) : []
    })
    $effect(() =>
      follower.want({ subject: 'headquarters', t: moment, ask: (at, signal) => asked.headquarters(at, signal) }),
    )
    return follower.stop
  })

  /** The same answer comes back at every moment of a day, so it is arranged once. */
  let last: { answer: Headquarters[]; badges: Badge[] } | undefined
  function arranged(answer: Headquarters[] = []) {
    if (last?.answer !== answer) last = { answer, badges: arrange(answer) }
    return last.badges
  }

  const west = $derived((box.width * from) / 100)
  const east = $derived((box.width * to) / 100)
  const placed = $derived(
    placeBadges(badges, { lat: latitude, lng: longitude, zoom: level }, box, west, east),
  )

  let pointer = $state.raw<{ x: number; y: number }>()
  let focused = $state<number>()
  const under = $derived(pointer && badgeAt(placed, pointer.x, pointer.y))
  const named = $derived(new Set([open, focused, under?.hq.alliance]))
  /** One badge takes Tab, the arrow keys go from there: the last focused, else the most central. */
  const entry = $derived.by(() => {
    if (placed.some(({ hq }) => hq.alliance === focused)) return focused
    const off = ({ x, y }: Placed) => Math.hypot(x - box.width / 2, y - box.height / 2)
    return placed.reduce<Placed | undefined>((a, b) => (a && off(a) <= off(b) ? a : b), undefined)?.hq.alliance
  })

  $effect(() => {
    document.documentElement.classList.toggle('on-badge', !!under)
    return () => document.documentElement.classList.remove('on-badge')
  })

  let press: { id: number; x: number; y: number; at: number; hq: Headquarters } | undefined

  function onDown(event: PointerEvent) {
    press = undefined
    const { pointerId: id, clientX: x, clientY: y } = event
    // A second finger is a pinch.
    if (!event.isPrimary || event.button !== 0 || x < west || x >= east || !isMap(event.target, y)) return
    const badge = badgeAt(placed, x, y)
    if (badge) press = { id, x, y, at: event.timeStamp, hq: badge.hq }
  }

  function onMove(event: PointerEvent) {
    const { clientX: x, clientY: y } = event
    if (press?.id === event.pointerId && Math.hypot(x - press.x, y - press.y) > SLOP) press = undefined
    if (event.pointerType === 'touch') return
    pointer = x >= west && x < east && isMap(event.target, y) ? { x, y } : undefined
  }

  function onUp(event: PointerEvent) {
    if (press?.id !== event.pointerId) return
    const { hq, at } = press
    press = undefined
    if (event.pointerType !== 'touch' || event.timeStamp - at < TAP_MS) onOpen(hq, false)
  }

  let layer: HTMLElement
  const ARROWS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }

  function onKey(event: KeyboardEvent, badge: Placed) {
    const arrow = ARROWS[event.key]
    if (!arrow) return
    event.preventDefault()
    const next = neighbour(placed, badge, ...arrow)
    if (next) layer.querySelector<HTMLElement>(`[data-alliance="${next.hq.alliance}"]`)?.focus()
  }

  let widths = $state<Record<number, number>>({})
  /** Keeps a label inside this moment's part of the map. */
  const shift = ({ hq, x }: Placed) => {
    const half = (widths[hq.alliance] ?? 0) / 2 + LABEL_EDGE
    return Math.round(Math.max(west + half, Math.min(east - half, x)) - x)
  }
</script>

<svelte:window
  onpointerdowncapture={onDown}
  onpointermovecapture={onMove}
  onpointerupcapture={onUp}
  onpointercancelcapture={() => (press = undefined)}
/>
<svelte:document onpointerleave={() => (pointer = undefined)} />

<div
  bind:this={layer}
  class="headquarters"
  role="group"
  aria-label={m.alliance_all_headquarters()}
  style:height={`${box.height}px`}
  style:clip-path={`inset(0 ${100 - to}% 0 ${from}%)`}
>
  {#each placed as badge (badge.hq.alliance)}
    {@const { hq, x, y, dot } = badge}
    {@const top = y - (dot ? DOT / 2 : BADGE.side + BADGE.pointer)}
    <button
      class:dot
      class:named={named.has(hq.alliance)}
      data-alliance={hq.alliance}
      style:transform={`translate(${x}px, ${y}px)`}
      tabindex={hq.alliance === entry ? 0 : -1}
      aria-label={m.alliance_hq_of({ name: hq.name })}
      onclick={() => onOpen(hq, true)}
      onfocus={() => (focused = hq.alliance)}
      onblur={() => (focused = undefined)}
      onkeydown={(event) => onKey(event, badge)}
    >
      {#if dot}
        <span class="mark"></span>
      {:else}
        <span class="frame"><Picture src={hq.picture} seed={hq.seed || `alliance-${hq.alliance}`} size={32} /></span>
        <svg viewBox="0 0 14 9" width="14" height="9" shape-rendering="crispEdges" aria-hidden="true">
          <path d="M0 0h14v3h-3v3H9v3H5V6H3V3H0z" />
        </svg>
      {/if}
      {#if named.has(hq.alliance)}
        <span
          class="label"
          class:below={top < LABEL}
          bind:offsetWidth={widths[hq.alliance]}
          style:translate={`calc(-50% + ${shift(badge)}px) 0`}
        >
          <bdi>{hq.name}</bdi>
          <span class="tag">{m.alliance_hq()}</span>
        </span>
      {/if}
    </button>
  {/each}
</div>

<style>
  :global(:root.on-badge *) {
    cursor: pointer !important;
  }
  .headquarters {
    --frame: #615dff;
    --edge: #2f2d80;
    position: fixed;
    inset: 0 0 auto;
    overflow: hidden;
    pointer-events: none;
  }
  /* A point on the map: everything hangs from it. */
  button {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    padding: 0;
    border: 0;
    background: none;
    outline: none;
  }
  .named {
    z-index: 1;
  }
  /* The picture at half its size, in Wplace's frame and stepped pointer. */
  .frame {
    position: absolute;
    bottom: 9px;
    left: -19px;
    border: 2px solid var(--frame);
    outline: 1px solid var(--edge);
    outline-offset: 0;
    margin: 1px;
  }
  svg {
    position: absolute;
    bottom: 0;
    left: -7px;
    fill: var(--frame);
  }
  .mark {
    position: absolute;
    top: -5px;
    left: -5px;
    box-sizing: border-box;
    width: 10px;
    height: 10px;
    border: 2px solid var(--edge);
    background: var(--frame);
  }
  button:focus-visible :is(.frame, .mark) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* Dark in both themes, as Wplace's. */
  .label {
    position: absolute;
    bottom: 54px;
    left: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 6px 0 8px;
    border: 1px solid #2c2e34;
    background: #0b0c0e;
    color: #f2f2f2;
    font: 500 var(--size-small) / 1 var(--font);
    white-space: nowrap;
  }
  .dot .label {
    bottom: 12px;
  }
  .label.below {
    top: 8px;
    bottom: auto;
  }
  .tag {
    padding: 3px 4px;
    background: #2c2e34;
    color: #d3d6dc;
    font-size: 10px;
  }
  :global([data-caelestis-style='pixel']) .tag {
    font-size: var(--size-tiny);
  }
</style>
