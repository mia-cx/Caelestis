<script lang="ts">
  import type { StudioWindowId, TemplateStudioIntent, TemplateStudioModel } from './model.js'
  import ColourWindow from './windows/ColourWindow.svelte'
  import DimensionsWindow from './windows/DimensionsWindow.svelte'
  import DitherWindow from './windows/DitherWindow.svelte'
  import EffectsWindow from './windows/EffectsWindow.svelte'
  import PaletteWindow from './windows/PaletteWindow.svelte'
  import ScopesWindow from './windows/ScopesWindow.svelte'

  /** One studio panel's controls, by id, inside whatever window or sheet shows it. */
  let { id, model, onIntent }: { id: StudioWindowId; model: TemplateStudioModel; onIntent: (intent: TemplateStudioIntent) => void } = $props()
</script>

{#if id === 'dimensions'}
  <DimensionsWindow {model} {onIntent} />
{:else if id === 'palette'}
  <PaletteWindow {model} {onIntent} />
{:else if id === 'colour'}
  <ColourWindow {model} {onIntent} />
{:else if id === 'dither'}
  <DitherWindow {model} {onIntent} />
{:else if id === 'effects'}
  <EffectsWindow {model} {onIntent} />
{:else if id === 'scopes'}
  <ScopesWindow {model} {onIntent} />
{/if}
