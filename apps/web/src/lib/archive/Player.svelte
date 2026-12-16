<script lang="ts" module>
  import type { ArchiveView } from './link.js'

  /** Central Tokyo, where the moments below play. */
  const TOKYO = { lat: 35.6812, lng: 139.7963 }

  /**
   * What the player can show: each one a real view and span of the timelapse. The flag in central
   * Tokyo was griefed between 14:07 and 14:15 UTC and half cleaned by 14:27.
   */
  export const MOMENTS = {
    years: {
      label: 'Tokyo since August 2025',
      view: { ...TOKYO, zoom: 13, t: '2025-08-09T22:00Z', span: '500d' },
    },
    grief: {
      label: 'A flag griefed on 16 Dec 2026',
      view: { lat: 35.6735, lng: 139.7868, zoom: 14, t: '2026-12-16T14:00Z', span: '30m', duration: '15s' },
    },
    day: {
      label: "Tokyo's last day",
      view: { ...TOKYO, zoom: 13 },
    },
  } as const satisfies Record<string, { label: string; view: ArchiveView }>

  export type Moment = keyof typeof MOMENTS
</script>

<script lang="ts">
  import { archiveLink } from './link.js'

  /**
   * The timelapse's own embed in an iframe: the real player, looping a moment's span while a
   * quarter of it is on screen and pausing off it. Picking another moment reloads the frame, so
   * the page only ever holds one player.
   */
  let { moment = $bindable('years'), id }: { moment?: Moment; id?: string } = $props()

  const shown = $derived(MOMENTS[moment])
  const src = $derived(archiveLink(shown.view, 'embed'))

  /** A Tab pressed this recently before focus enters the frame means the reader moved it there. */
  const TAB_MS = 500

  let frame: HTMLIFrameElement
  /** The embed's player has yet to start: when it does, it takes keyboard focus. */
  let starting = true
  let pointerOver = false
  let tabbedAt = Number.NEGATIVE_INFINITY
  /** Where focus was in the page before the frame took it. */
  let returnTo: HTMLElement | undefined

  $effect(() => {
    void src
    starting = true
  })

  // The player focuses its canvas as it starts, which would pull a keyboard reader out of the
  // page on every load. Until it has done so once, focus goes back where it was, unless the reader
  // clicked or tabbed into the frame themselves.
  $effect(() => {
    const remember = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target !== frame) returnTo = event.target
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab') tabbedAt = performance.now()
    }
    const reclaim = () =>
      setTimeout(() => {
        if (document.activeElement !== frame || !starting) return
        starting = false
        if (pointerOver || performance.now() - tabbedAt < TAB_MS) return
        if (returnTo?.isConnected) returnTo.focus({ preventScroll: true })
        else frame.blur()
      })
    const enter = () => (pointerOver = true)
    const leave = () => (pointerOver = false)
    document.addEventListener('focusin', remember)
    document.addEventListener('keydown', key)
    window.addEventListener('blur', reclaim)
    frame.addEventListener('pointerenter', enter)
    frame.addEventListener('pointerleave', leave)
    return () => {
      document.removeEventListener('focusin', remember)
      document.removeEventListener('keydown', key)
      window.removeEventListener('blur', reclaim)
      frame.removeEventListener('pointerenter', enter)
      frame.removeEventListener('pointerleave', leave)
    }
  })
</script>

<div {id} class="flex flex-col gap-3">
  <div class="panel aspect-[4/5] w-full overflow-hidden sm:aspect-[4/3]">
    <iframe
      bind:this={frame}
      class="block h-full w-full border-0"
      {src}
      title="Wplace timelapse: {shown.label}"
    ></iframe>
  </div>

  <fieldset>
    <legend class="sr-only">What the player shows</legend>
    <div class="flex flex-wrap gap-2">
      {#each Object.entries(MOMENTS) as [key, { label }] (key)}
        <label class="chip">
          <input class="sr-only" type="radio" name="moment" value={key} bind:group={moment} />
          {label}
        </label>
      {/each}
    </div>
  </fieldset>
</div>

<style>
  /* A pixel button that stays pressed in Wplace blue while its moment plays. */
  .chip {
    display: inline-flex;
    align-items: center;
    min-height: 2.75rem;
    padding-inline: 0.75rem;
    border: 2px solid var(--ink);
    background: var(--thumb);
    color: var(--ink);
    box-shadow: inset -2px -2px 0 var(--bevel);
    cursor: pointer;
  }

  .chip:has(:checked) {
    background: var(--accent);
    color: var(--on-accent);
    box-shadow: inset 2px 2px 0 color-mix(in oklab, var(--accent) 60%, black);
  }

  .chip:has(:focus-visible) {
    outline: var(--ui-px) solid var(--accent);
    outline-offset: 2px;
  }
</style>
