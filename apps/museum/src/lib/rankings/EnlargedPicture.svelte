<script lang="ts">
  /** A headquarters as large as the window; pressing one larger than the window shows it pixel for
   * pixel. It stays open while the picture changes with time. */
  import * as m from '@caelestis/i18n/messages'
  import { onDestroy, onMount, tick } from 'svelte'
  import PanelButton from '../PanelButton.svelte'
  import { fitted, type Painted } from './canvas.ts'
  import PaintedCanvas from './PaintedCanvas.svelte'

  let { picture, name, onClose }: { picture: Painted; name: string; onClose: () => void } = $props()

  /** The room around it, in CSS pixels, and the most a tiny drawing is enlarged. */
  const MARGIN = 24
  const MOST = 24

  let dialog: HTMLDialogElement
  let stage: HTMLElement
  onMount(() => dialog.showModal())
  // Also when the moment moves to before anything was painted.
  onDestroy(() => onClose())

  let innerWidth = $state(0)
  let innerHeight = $state(0)
  const fit = $derived(
    fitted(picture, { width: innerWidth - 2 * MARGIN, height: innerHeight - 2 * MARGIN }, MOST),
  )
  let full = $state(false)

  /** Shows it pixel for pixel around where it was pressed, or whole again. */
  async function toggleFull(event: MouseEvent & { currentTarget: HTMLElement }) {
    const box = event.currentTarget.getBoundingClientRect()
    // A press from the keyboard has no place: the middle.
    const [x, y] = event.detail
      ? [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height]
      : [0.5, 0.5]
    full = !full
    await tick()
    if (full) {
      stage.scrollTo(
        stage.scrollWidth * x - stage.clientWidth / 2,
        stage.scrollHeight * y - stage.clientHeight / 2,
      )
    }
  }
</script>

<svelte:window bind:innerWidth bind:innerHeight />

<dialog bind:this={dialog} aria-label={m.alliance_hq_of({ name })} onclose={onClose}>
  <!-- Around the picture, a press closes it; Escape and the button do too. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="stage"
    bind:this={stage}
    onclick={(event) => event.target === event.currentTarget && dialog.close()}
  >
    {#if fit < 1}
      <button class:full onclick={toggleFull} aria-label={full ? m.alliance_whole() : m.alliance_full_size()}>
        <PaintedCanvas {picture} scale={full ? 1 : fit} />
      </button>
    {:else}
      <PaintedCanvas {picture} scale={fit} />
    {/if}
  </div>
  <div class="close">
    <PanelButton icon="close" aria-label={m.common_close()} title={m.export_close_title()} onclick={() => dialog.close()} />
  </div>
</dialog>

<style>
  dialog {
    width: 100vw;
    max-width: none;
    height: 100dvh;
    max-height: none;
    margin: 0;
    padding: 0;
    overflow: hidden;
    border: 0;
    background: none;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.75);
  }
  .stage {
    display: grid;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 24px;
    /* Safe, so the start of a picture larger than the window can still be scrolled to. */
    place-content: safe center;
  }
  button {
    display: block;
    padding: 0;
    border: 0;
    background: none;
    cursor: zoom-in;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .full {
    cursor: zoom-out;
  }
  .close {
    position: absolute;
    top: 12px;
    right: 12px;
  }
  :global([data-caelestis-style='classic']) .close {
    border-radius: 6px;
    background: var(--surface);
  }
</style>
