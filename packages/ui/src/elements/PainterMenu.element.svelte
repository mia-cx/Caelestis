<svelte:options customElement={{ shadow: 'open', props: { model: { type: 'Object' } } }} />

<script lang="ts">
  import PixelStyles from '../foundations/PixelStyles.svelte'
  import PainterMenu from '../painter-menu/PainterMenu.svelte'
  import type { PainterMenuModel } from '../painter-menu/model.js'
  import { intentEmitter } from './registry.js'

  let { model }: { model?: PainterMenuModel | undefined } = $props()
  const emit = intentEmitter($host(), 'caelestis-painter-menu')
</script>

<PainterMenu {model} onIntent={emit} />

<PixelStyles />

<style>:host { display: contents; }</style>
