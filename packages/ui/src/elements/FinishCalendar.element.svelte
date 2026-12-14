<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import FinishCalendar from '../finish-calendar/FinishCalendar.svelte'
  import type { FinishCalendarModel } from '../finish-calendar/model.js'
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import { intentEmitter } from './registry.js'

  let { model }: { model?: FinishCalendarModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-finish-calendar')
</script>

{#if model}<FinishCalendar {model} onIntent={emit} />{/if}

<PixelStyles />

<style>:host { display: contents; }</style>
