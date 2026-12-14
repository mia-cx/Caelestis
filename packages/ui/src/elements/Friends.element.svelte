<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import FriendsMenu from '../friends/FriendsMenu.svelte'
  import type { FriendsMenuModel } from '../friends/model.js'
  import { intentEmitter } from './registry.js'

  let { model }: { model?: FriendsMenuModel } = $props()
  const emit = intentEmitter($host(), 'caelestis-friends')
</script>

{#if model}<FriendsMenu {model} onIntent={emit} />{/if}

<PixelStyles />

<style>:host { display: contents; }</style>
