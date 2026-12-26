<script lang="ts">
  import * as m from '@caelestis/i18n/messages'
  import type { LayoutRect } from '@caelestis/shared'
  import { tick } from 'svelte'
  import Button from '../foundations/Button.svelte'
  import Icon from '../foundations/Icon.svelte'
  import MenuStyles from '../foundations/MenuStyles.svelte'
  import type { GuideIntent, GuideModel, GuideStep } from './model.js'
  import { placeCard, placeLabels } from './place.js'

  /**
   * The first-run guide: an outline on the painter's own buttons, what each one does beside it, and
   * a card. Only the card takes the pointer, so the map and every button keep working under it.
   */
  let { model, onIntent }: { model: GuideModel; onIntent: (intent: GuideIntent) => void } = $props()

  type Spot = { readonly x: number; readonly y: number }

  let card = $state<HTMLElement>()
  let list = $state<HTMLElement>()
  let spots = $state<readonly (Spot | null)[]>([])
  let cardAt = $state<Spot | null>(null)
  /** Where the card is held, for this step at this screen size. */
  let held: { readonly key: string; readonly at: Spot } | null = null

  const labelled = $derived(model.buttons.filter(({ says }) => says !== undefined))

  const sizeOf = (el: HTMLElement) => ({ w: el.offsetWidth, h: el.offsetHeight })

  $effect(() => {
    if (card === undefined || list === undefined) return
    const { viewport, paint, onScreen, step, buttons } = model
    const boxes = [...list.children].filter((el) => el instanceof HTMLElement)
    const labels = labelled.map(({ rect }, index) => {
      const box = boxes[index]
      return { rect, size: box === undefined ? { w: 0, h: 0 } : sizeOf(box) }
    })
    const next = placeLabels(labels, onScreen, viewport)
    const covered: LayoutRect[] = next.flatMap((spot, index) => {
      const size = labels[index]?.size
      return spot === null || size === undefined ? [] : [{ ...spot, ...size }]
    })
    const key = `${step} ${viewport.width} ${viewport.height}`
    const at = placeCard(sizeOf(card), {
      viewport,
      paint,
      keepClear: [...onScreen, ...covered],
      near: step === 'moon' ? (buttons[0]?.rect ?? null) : null,
      held: held?.key === key ? held.at : null,
    })
    held = { key, at }
    spots = next
    cardAt = at
  })

  // Focus goes to the card as it opens, unless the painter is using something else on the page. It
  // goes to the card itself, so a key pressed for the map doesn't press one of its buttons. The card
  // can't take it before it has a spot, as it's hidden until then.
  let opened = false
  $effect(() => {
    if (opened || cardAt === null) return
    opened = true
    void tick().then(() => {
      if (document.activeElement === document.body) card?.focus({ preventScroll: true })
    })
  })

  const at = ({ x, y }: Spot): string => `left: ${x}px; top: ${y}px;`
  const spotStyle = (spot: Spot | null | undefined): string =>
    spot == null ? 'visibility: hidden;' : at(spot)
  const box = (rect: LayoutRect): string => `${at(rect)} width: ${rect.w}px; height: ${rect.h}px;`

  const TEXT: Readonly<Record<GuideStep, { readonly title: string; readonly body: string }>> = {
    moon: { title: m.guide_moon_title(), body: m.guide_moon_inside() },
    layout: { title: m.guide_layout_title(), body: `${m.guide_layout_how()} ${m.guide_layout_hidden()}` },
  }

  /** The card's keys are its own: Wplace and the map never hear them. */
  const onKey = (event: KeyboardEvent): void => {
    if (!['Escape', 'Enter', ' '].includes(event.key)) return
    event.stopPropagation()
    if (event.key === 'Escape') onIntent({ type: 'skip' })
    // Held down on Next, Enter would press the next step's button too.
    if (event.repeat) event.preventDefault()
  }
</script>

<MenuStyles />

{#each model.buttons as button (button.id)}<div class="ring" class:many={model.step === 'layout'} style={box(button.rect)}></div>{/each}
<!-- Not modal: the page under it stays usable, and Escape only skips while focus is in the card. -->
<div
  class="card caelestis-menu"
  role="dialog"
  aria-labelledby="title"
  aria-describedby="body"
  tabindex="-1"
  style={spotStyle(cardAt)}
  bind:this={card}
  onkeydown={onKey}
>
  <div aria-live="polite">
    <h2 id="title">{TEXT[model.step].title}</h2>
    <p id="body">{TEXT[model.step].body}</p>
  </div>
  <div class="actions">
    <Button label={m.guide_skip()} kind="ghost" size="small" onclick={() => onIntent({ type: 'skip' })} />
    <!-- One button for both steps, so focus stays on it. -->
    <Button
      label={model.step === 'moon' ? m.guide_next() : model.editLayout.label}
      kind="primary"
      size="small"
      onclick={() => onIntent({ type: model.step === 'moon' ? 'next' : 'edit-layout' })}
    >
      {#if model.step === 'moon'}{m.guide_next()}{:else}<Icon name={model.editLayout.icon} size="1rem" />{model.editLayout.label}{/if}
    </Button>
  </div>
</div>
<ul bind:this={list}>
  {#each labelled as button, index (button.id)}<li style={spotStyle(spots[index])}>{button.says}</li>{/each}
</ul>

<style>
  .ring, .card, li { position: absolute; box-sizing: border-box; }
  /* Two rings, so it shows on any map: the page's surface around the primary one. */
  .ring { border-radius: var(--caelestis-pill-radius); outline: 3px solid var(--caelestis-primary); outline-offset: 2px; box-shadow: 0 0 0 7px var(--caelestis-surface); }

  /* Around every button at once, a hairline is enough, and stays clear of the next button's. */
  .ring.many { outline-width: 2px; outline-offset: 0; box-shadow: 0 0 0 3px var(--caelestis-surface); }

  .card { z-index: 1; display: flex; flex-direction: column; gap: 0.75rem; inline-size: min(18rem, calc(100% - 1rem)); padding: 0.75rem; pointer-events: auto; box-shadow: var(--caelestis-popover-shadow); }
  .card:focus { outline: none; }
  h2 { margin: 0; font: 600 0.9375rem/1.3 var(--caelestis-font); text-wrap: balance; }
  p { margin: 0.25rem 0 0; font: 400 0.875rem/1.4 var(--caelestis-font); text-wrap: pretty; }
  .actions { display: flex; gap: 0.5rem; justify-content: flex-end; }

  ul { margin: 0; padding: 0; list-style: none; }
  /* Beside each button, inside its half of a phone's screen. */
  li { max-inline-size: min(12rem, calc(50vw - 4.25rem)); inline-size: max-content; padding: 0.25rem 0.5rem; border-radius: var(--caelestis-radius); background: var(--caelestis-surface); color: var(--caelestis-text); font: 500 0.75rem/1.25 var(--caelestis-font); box-shadow: var(--caelestis-popover-shadow); }

  @media (prefers-reduced-motion: no-preference) {
    .ring, .card, li { animation: appear var(--caelestis-duration-fast) var(--caelestis-ease-smooth-out); }
    @keyframes appear { from { opacity: 0; } }
  }
</style>
