<script lang="ts">
  /** An alliance's headquarters: a canvas of its own, cropped to what was painted there. Pressing
   * it shows it as large as the window; pressing that shows a larger one pixel for pixel. */
  import * as m from '@caelestis/i18n/messages'
  import { tick } from 'svelte'
  import type { Attachment } from 'svelte/attachments'
  import PanelButton from '../PanelButton.svelte'
  import { fitted, loadPainted } from './canvas.ts'

  let { src, name }: { src: string; name: string } = $props()

  /** The most it takes in the card, in CSS pixels, and the room around it when large. */
  const CARD = { width: 296, height: 200 }
  const MARGIN = 24
  /** The most a tiny drawing is enlarged, in the card and large: past this it is only squares. */
  const MOST = { card: 8, large: 24 }

  let painted = $state.raw<ImageBitmap>()
  let gone = $state(false)
  $effect(() => {
    const loading = new AbortController()
    loadPainted(src, loading.signal).then(
      (picture) => {
        if (loading.signal.aborted) return picture?.close()
        painted = picture
        gone = !picture
      },
      (error) => {
        if (loading.signal.aborted) return
        console.error(error)
        gone = true
      },
    )
    return () => loading.abort()
  })

  const draw = (picture: ImageBitmap): Attachment<HTMLCanvasElement> => (canvas) => {
    canvas.width = picture.width
    canvas.height = picture.height
    canvas.getContext('2d')?.drawImage(picture, 0, 0)
  }

  let dialog = $state<HTMLDialogElement>()
  let open = $state(false)
  let stage = $state<HTMLElement>()
  let innerWidth = $state(0)
  let innerHeight = $state(0)
  const fit = $derived(
    painted
      ? fitted(painted, { width: innerWidth - 2 * MARGIN, height: innerHeight - 2 * MARGIN }, MOST.large)
      : 1,
  )
  /** Whether a picture larger than the window shows pixel for pixel. */
  let full = $state(false)
  const scale = $derived(full ? 1 : fit)

  async function show() {
    full = false
    open = true
    await tick()
    dialog?.showModal()
  }

  /** Shows it pixel for pixel around where it was pressed, or whole again. */
  async function toggleFull(event: MouseEvent & { currentTarget: HTMLElement }) {
    if (fit >= 1 || !stage) return
    const box = event.currentTarget.getBoundingClientRect()
    // A press from the keyboard has no place: the middle.
    const part = event.detail
      ? [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height]
      : [0.5, 0.5]
    full = !full
    await tick()
    if (full) {
      stage.scrollTo(
        stage.scrollWidth * part[0] - stage.clientWidth / 2,
        stage.scrollHeight * part[1] - stage.clientHeight / 2,
      )
    }
  }
</script>

<svelte:window bind:innerWidth bind:innerHeight />

{#snippet picture(bitmap: ImageBitmap, size: number)}
  <canvas
    {@attach draw(bitmap)}
    class:sharp={size >= 1}
    style:width={`${bitmap.width * size}px`}
    style:height={`${bitmap.height * size}px`}
  ></canvas>
{/snippet}

{#if !gone}
  <figure>
    <figcaption>{m.alliance_headquarters()}</figcaption>
    <button
      class="small"
      style:height={`${CARD.height}px`}
      disabled={!painted}
      title={m.alliance_enlarge()}
      aria-label={m.alliance_enlarge()}
      onclick={show}
    >
      {#if painted}{@render picture(painted, fitted(painted, CARD, MOST.card))}{/if}
    </button>
  </figure>
{/if}

{#if open && painted}
  <dialog bind:this={dialog} aria-label={m.alliance_hq_of({ name })} onclose={() => (open = false)}>
    <!-- Around the picture, a press closes it; Escape and the button do too. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="stage"
      bind:this={stage}
      onclick={(event) => event.target === event.currentTarget && dialog?.close()}
    >
      {#if fit < 1}
        <button class:full onclick={toggleFull} aria-label={full ? m.alliance_whole() : m.alliance_full_size()}>
          {@render picture(painted, scale)}
        </button>
      {:else}
        {@render picture(painted, scale)}
      {/if}
    </div>
    <div class="close">
      <PanelButton icon="close" aria-label={m.common_close()} title={m.export_close_title()} onclick={() => dialog?.close()} />
    </div>
  </dialog>
{/if}

<style>
  figure {
    flex: none;
    margin: 0;
    padding: 0 12px 12px;
  }
  figcaption {
    margin-bottom: 4px;
    color: var(--muted);
    font-size: var(--size-small);
  }
  /* A grey that both black and white ink show on, in either theme. */
  canvas {
    display: block;
    background: #c9ccd3;
  }
  .sharp {
    image-rendering: pixelated;
  }
  button {
    display: block;
    padding: 0;
    border: 0;
    background: none;
  }
  .small {
    display: grid;
    place-items: center;
    width: 100%;
    background: #c9ccd3;
    cursor: zoom-in;
  }
  .small:disabled {
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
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
  .stage button {
    cursor: zoom-in;
  }
  .stage .full {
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
