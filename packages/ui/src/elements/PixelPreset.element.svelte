<svelte:options customElement={{ shadow: { mode: 'open', delegatesFocus: true }, props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import PixelPreset from '../appearance/PixelPreset.svelte'
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import type { AppearancePresetModel } from '../appearance/model.js'
  import { intentEmitter } from './registry.js'

  /** One pixel style preset on its own, for a host that lays presets out itself. */
  let { model }: { model?: AppearancePresetModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-pixel-preset')
</script>

{#if model}
  <PixelPreset preset={model} onclick={() => model && emit({ type: 'pixel-preset', id: model.id })} />
{/if}

<PixelStyles />

<style>
  :host { display: block; }
</style>
