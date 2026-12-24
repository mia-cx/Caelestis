<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import Challenges from '../challenges/Challenges.svelte'
  import type { ChallengesModel } from '../challenges/model.js'
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import { intentEmitter } from './registry.js'

  let { model }: { model?: ChallengesModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-challenges')
</script>

{#if model}<Challenges {model} onIntent={emit} />{/if}

<PixelStyles />

<style>:host { display: contents; }</style>
