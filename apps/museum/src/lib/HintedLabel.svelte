<script lang="ts">
  /** A field's label with a tooltip that explains it (DESIGN.md): it shows while the pointer is
   * over the label or its "?", while the "?" has focus, and on a tap. The field names the
   * tooltip, `<its id>-hint`, as its description. */
  import * as m from '@caelestis/i18n/messages'

  type Props = { for: string; label: string; hint: string }

  let { for: field, label, hint }: Props = $props()

  /** Clear of the padding of the panel around the label. */
  const BESIDE = 18
  const GAP = 6
  const EDGE = 8

  let anchor: HTMLElement
  let tip: HTMLElement
  let shown = $state(false)

  function show() {
    if (shown) return
    tip.showPopover()
    shown = true
    place()
  }

  function place() {
    if (!shown) return
    const at = anchor.getBoundingClientRect()
    const { offsetWidth: width, offsetHeight: height } = tip
    const within = (start: number, size: number, end: number) => Math.max(EDGE, Math.min(start, end - size - EDGE))
    // Beside the panel, where it covers no setting; without the room, as on a phone, above the
    // label, or below it where the window begins.
    let left = at.left - BESIDE - width
    let top = within(at.top + (at.height - height) / 2, height, innerHeight)
    if (left < EDGE) {
      left = within(at.left, width, innerWidth)
      top = at.top - GAP - height
      if (top < EDGE) top = at.bottom + GAP
    }
    tip.style.top = `${top}px`
    tip.style.left = `${left}px`
  }

  function hide() {
    if (!shown) return
    tip.hidePopover()
    shown = false
  }
</script>

<!-- The tooltip follows its label as a panel scrolls. A tap elsewhere closes it, since Safari
     gives a tapped button no focus to lose. -->
<svelte:window
  onscrollcapture={place}
  onkeydown={(event) => event.key === 'Escape' && hide()}
  onpointerdowncapture={(event) => !anchor.contains(event.target as Node) && hide()}
/>

<!-- svelte-ignore a11y_no_static_element_interactions (hovering only repeats what focus does) -->
<span
  class="hinted"
  bind:this={anchor}
  onpointerenter={(event) => event.pointerType === 'mouse' && show()}
  onpointerleave={(event) => event.pointerType === 'mouse' && hide()}
>
  <label for={field}>{label}</label>
  <button type="button" aria-label={m.export_about({ label })} aria-describedby="{field}-hint" onclick={show} onfocus={show} onblur={hide}>?</button>
  <span class="tip caelestis-surface" id="{field}-hint" role="tooltip" popover="manual" bind:this={tip}>{hint}</span>
</span>

<style>
  .hinted {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font-size: var(--size-small);
  }
  button {
    display: grid;
    place-items: center;
    position: relative;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 1px solid currentColor;
    border-radius: 50%;
    background: none;
    color: var(--muted);
    font: 10px/1 var(--font);
    cursor: help;
  }
  :global([data-caelestis-style='pixel']) button {
    border-radius: 0;
    font-size: 12px;
  }
  /* A finger's worth of room around the mark. */
  button::after {
    content: '';
    position: absolute;
    inset: -10px;
  }
  .hinted:hover button,
  button:focus-visible {
    color: var(--text);
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .tip {
    position: fixed;
    inset: auto;
    box-sizing: border-box;
    width: max-content;
    max-width: 240px;
    margin: 0;
    padding: 8px 10px;
    color: var(--text);
    font: var(--size-small) / 1.4 var(--font);
    overflow: visible;
  }
  /* Bridges the gap to the label, so a pointer can move onto the tooltip. */
  .tip::before {
    content: '';
    position: absolute;
    inset: -8px -20px;
    z-index: -1;
  }
  :global([data-caelestis-style='classic']) .tip {
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
  }
</style>
