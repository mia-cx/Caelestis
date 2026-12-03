<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' }, groups: { type: 'Array' } } }} />
<script lang="ts">
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import type { StudioWindowId, TemplateStudioModel } from '../studio/model.js'
  import StudioPanels from '../studio/StudioPanels.svelte'
  import { intentEmitter } from './registry.js'
  let { model, groups = [] }: { model?: TemplateStudioModel; groups?: readonly (readonly StudioWindowId[])[] } = $props()
  const emit = intentEmitter($host(), 'caelestis-studio-panels')
</script>
{#if model}<StudioPanels {model} {groups} onIntent={emit} />{/if}
<PixelStyles />

<style>
  :host { display: block; }
</style>
