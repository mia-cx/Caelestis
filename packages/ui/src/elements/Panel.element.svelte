<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import Panel from '../panel/Panel.svelte'
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import type { PanelIntent, PanelModel } from '../panel/model.js'
  import { intentEmitter } from './registry.js'

  let { model }: { model?: PanelModel } = $props()
  const element: HTMLElement = $host()
  const dispatch = intentEmitter(element, 'caelestis-panel')

  $effect(() => {
    if (!model) return
    element.style.width = `${model.width}px`
    if (model.side === undefined) delete element.dataset.side
    else element.dataset.side = model.side
  })

  const emit = (detail: PanelIntent): void => {
    if (detail.type === 'resize-preview' || detail.type === 'resize-commit') {
      element.style.width = `${detail.width}px`
    }
    dispatch(detail)
  }
</script>

{#if model}
  <div class="pane">
    <!-- The rail's controls come from the host's light DOM. Native slots, written as svelte:element
         so Svelte doesn't read them as its own legacy slots. -->
    <!-- The rail's controls are a dock: edit layout reads its box from `data-layout-dock`. -->
    {#snippet rail()}
      <div class="rail-dock" data-layout-dock="rail">
        <svelte:element this={'slot'} name="rail" />
      </div>
      <div class="rail-end" class:dimmed={model.editingLayout} hidden={model.railOnly}>
        <hr />
        <svelte:element this={'slot'} name="rail-end" />
      </div>
    {/snippet}
    <Panel {model} onIntent={emit} rail={model.rail ? rail : undefined} />
  </div>
{/if}

<PixelStyles />

<style>
  :host { display: block; min-block-size: 0; }
  /* The userscript mounts/removes this host directly; the JS helper drives it through data-state.
     The slide lives on .pane, not :host: the host's layout box stays untransformed so the map
     controls measuring its edge always see the resting position, and a transformed ancestor would
     pin position:fixed descendants for the whole dwell — so at rest (data-state gone or open)
     there is no transform and no will-change. --pane-inset is how far the host sits from the edge
     it slides out over, set inline by the mounter; data-side='left' slides it out to the left. */
  :host {
    --pane-open-dur: var(--caelestis-duration-medium);
    --pane-close-dur: var(--caelestis-duration-fast);
    --pane-inset: 0px;
    --pane-dir: 1;
    --pane-ease: var(--caelestis-ease-smooth-out);
    --caelestis-surface-close-duration: var(--pane-close-dur);
  }
  :host([data-side='left']) { --pane-dir: -1; }
  .pane { block-size: 100%; min-block-size: 0; }
  .pane {
    transform: translateX(calc(var(--pane-dir) * (100% + var(--pane-inset))));
    opacity: 0;
    transition:
      transform var(--pane-open-dur) var(--pane-ease),
      opacity   var(--pane-open-dur) var(--pane-ease);
  }
  :host([data-state='open']) .pane { transform: none; opacity: 1; }
  :host([data-state='closing']) .pane { transform: translateX(calc(var(--pane-dir) * (100% + var(--pane-inset)))); opacity: 0; pointer-events: none; transition-duration: var(--pane-close-dur); }
  @media (prefers-reduced-motion: reduce) {
    .pane { transition: none !important; }
  }

  /* The rail's controls fill it down to its foot, so the whole column takes drops. */
  .rail-dock { display: flex; flex: 1; flex-direction: column; align-items: center; gap: 0.75rem; align-self: stretch; }
  /* Appearance and Settings sit at the rail's foot, below a separator. */
  .rail-end { display: flex; flex-direction: column; align-items: center; gap: 0.75rem; margin-block-start: auto; }
  .rail-end[hidden] { display: none; }
  .rail-end.dimmed { filter: brightness(0.4) saturate(0.7); }
  hr { align-self: stretch; margin: 0; border: 0; border-block-start: 1px solid var(--caelestis-border); }
</style>
