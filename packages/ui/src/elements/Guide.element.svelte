<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />
<script lang="ts">
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import Guide from '../guide/Guide.svelte'
  import type { GuideModel } from '../guide/model.js'
  import { intentEmitter } from './registry.js'
  let { model }: { model?: GuideModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-guide')
</script>
{#if model}<Guide {model} onIntent={emit} />{/if}
<PixelStyles />

<style>
  /* Over the whole stage; only its card takes the pointer. */
  :host { display: block; position: fixed; inset: 0; pointer-events: none; }
</style>
