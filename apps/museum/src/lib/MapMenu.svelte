<script lang="ts" module>
  /** An action in the map menu: a link to open, or something to do. A `done` label replaces
   * the item's own for a moment after it ran, such as "Link copied". */
  export type MenuItem = { label: string; href?: string; run?: () => Promise<unknown> | void; done?: string }
</script>

<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import { onMount } from 'svelte'

  type Props = {
    /** Where the menu opens, in CSS pixels from the viewport's top left. */
    x: number
    y: number
    items: MenuItem[]
    /** Called once the menu should close; focus goes back to the map. */
    onClose: () => void
  }

  let { x, y, items, onClose }: Props = $props()

  /** How long a finished item shows its `done` label before the menu closes. */
  const DONE_MS = 900
  const EDGE = 8

  let menu: HTMLElement
  let busy = $state<number>()
  let done = $state<number>()
  let at = $state({ left: 0, top: 0 })

  onMount(() => {
    // Opened near an edge, the menu flips to stay on screen.
    const { width, height } = menu.getBoundingClientRect()
    at = {
      left: x + width + EDGE > innerWidth ? Math.max(EDGE, x - width) : x,
      top: y + height + EDGE > innerHeight ? Math.max(EDGE, y - height) : y,
    }
    focusItem(0)
  })

  function focusItem(i: number) {
    const elements = menu.querySelectorAll<HTMLElement>('[role="menuitem"]')
    elements[(i + elements.length) % elements.length]?.focus()
  }

  function onKeydown(event: KeyboardEvent) {
    const elements = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const i = elements.indexOf(document.activeElement as HTMLElement)
    const moves: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }
    if (event.key in moves) {
      event.preventDefault()
      focusItem(moves[event.key])
    } else if (event.key === 'Tab') {
      event.preventDefault()
      onClose()
    }
  }

  async function activate(item: MenuItem, i: number) {
    if (busy !== undefined) return
    busy = i
    try {
      await item.run?.()
    } finally {
      busy = undefined
    }
    if (!item.done) return onClose()
    done = i
    setTimeout(onClose, DONE_MS)
  }
</script>

<!-- Capturing, since the player stops the map's pointer and key events from bubbling: a press
     anywhere outside the menu, or Escape wherever the focus is, closes it. -->
<svelte:window
  onpointerdowncapture={(event) => {
    if (!menu.contains(event.target as Node)) onClose()
  }}
  onkeydowncapture={(event) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }}
  onblur={onClose}
/>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div
  class="menu caelestis-menu"
  role="menu"
  aria-label={m.museum_this_place()}
  bind:this={menu}
  style:left={`${at.left}px`}
  style:top={`${at.top}px`}
  onkeydown={onKeydown}
>
  {#each items as item, i (item.label)}
    {#if item.href}
      <a role="menuitem" tabindex="-1" href={item.href} target="_blank" rel="noreferrer" onclick={() => onClose()}>{item.label}</a>
    {:else}
      <button role="menuitem" tabindex="-1" aria-busy={busy === i} onclick={() => activate(item, i)}>
        {done === i ? item.done : item.label}
      </button>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 10;
    display: flex;
    flex-direction: column;
    min-width: 200px;
    padding: 4px 0;
    font: var(--size) / 1.4 var(--font);
  }
  /* Pixel frames it in ink (caelestis-menu). */
  :global([data-caelestis-style='classic']) .menu {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  [role='menuitem'] {
    padding: 7px 12px;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    outline: none;
  }
  [role='menuitem']:hover,
  [role='menuitem']:focus-visible {
    background: var(--hover);
  }
  [aria-busy='true'] {
    color: var(--muted);
    cursor: progress;
  }
</style>
