<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />
<script lang="ts">
  import ProgressDates from '../progress-dates/ProgressDates.svelte'
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import type { ProgressDatesModel } from '../progress-dates/model.js'
  import { intentEmitter } from './registry.js'
  let { model }: { model?: ProgressDatesModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-progress-dates')
</script>
{#if model}<ProgressDates {model} onIntent={emit} />{/if}
<PixelStyles />

<style>:host { display: block; }</style>
