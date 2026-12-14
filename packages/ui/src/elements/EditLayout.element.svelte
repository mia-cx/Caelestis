<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />
<script lang="ts">
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import EditLayout from '../layout/EditLayout.svelte'
  import type { EditLayoutModel } from '../layout/model.js'
  import { intentEmitter } from './registry.js'
  let { model }: { model?: EditLayoutModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-edit-layout')
</script>
{#if model}<EditLayout {model} onIntent={emit} />{/if}
<PixelStyles />

<style>
  /* Over the whole stage; only its controls take the pointer until edit layout opens. */
  :host { display: block; position: fixed; inset: 0; pointer-events: none; }
</style>
